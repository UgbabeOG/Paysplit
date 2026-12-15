package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
	userstore "github.com/UgbabeOG/Paysplit/backend/internal/users"
)

type userIDContextKey struct{}

var countryCodePattern = regexp.MustCompile(`^[A-Za-z]{2}$`)

var (
	phoneNumberPattern        = regexp.MustCompile(`^\+?\d{7,16}$`)
	nigerianPhonePattern      = regexp.MustCompile(`^\+234\d{10}$`)
	nigerianTrunkPhonePattern = regexp.MustCompile(`^\+2340\d{10}$`)
	phoneSeparatorPattern     = regexp.MustCompile(`[\s()-]`)
)

// validatePhoneNumber mirrors the API-wide phone format rules: after removing
// separators the number must be 7–16 digits with an optional leading +, and a
// +234 number must carry a structurally valid Nigerian national number.
func validatePhoneNumber(phone string) bool {
	cleaned := phoneSeparatorPattern.ReplaceAllString(strings.TrimSpace(phone), "")
	if cleaned == "" || !phoneNumberPattern.MatchString(cleaned) {
		return false
	}
	if strings.HasPrefix(cleaned, "+234") {
		return nigerianPhonePattern.MatchString(cleaned) || nigerianTrunkPhonePattern.MatchString(cleaned)
	}
	return true
}

func (s *Server) clerkAuthEnabled() bool {
	return s.auth != nil && s.clerkKey != "" && s.clerkDirectory != nil
}

func (s *Server) localAuthEnabled() bool {
	return s.appEnv != "production" && !s.clerkAuthEnabled() && s.sessionSecret != ""
}

func (s *Server) requireLocalAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.appEnv == "production" || s.clerkAuthEnabled() {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Local authentication is disabled"})
			return
		}
		if s.sessionSecret == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Local authentication is not configured"})
			return
		}
		next.ServeHTTP(w, r)
	}
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.auth == nil && !s.localAuthEnabled() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Authentication is not configured"})
			return
		}
		header := r.Header.Get("Authorization")
		if !strings.HasPrefix(header, "Bearer ") {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Authentication required"})
			return
		}
		token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
		if token == "" || strings.ContainsAny(token, " \t\r\n") {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid authentication token"})
			return
		}

		var userID string

		// Local HS256 sessions are only valid when local auth is the active mode.
		if s.localAuthEnabled() {
			if claims, err := security.VerifyJWT(token, s.sessionSecret); err == nil {
				if claims.Role != "user" {
					writeJSON(w, http.StatusForbidden, map[string]string{"error": "Admin sessions cannot access user endpoints"})
					return
				}
				var dbVersion int
				dbErr := s.database.QueryRow(r.Context(), `
					SELECT id::text, token_version FROM users WHERE id = $1 AND role = 'user'`,
					claims.Subject,
				).Scan(&userID, &dbVersion)
				if errors.Is(dbErr, pgx.ErrNoRows) || dbErr != nil || dbVersion != claims.TokenVersion {
					writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Session has been revoked or expired"})
					return
				}
				ctx := context.WithValue(r.Context(), userIDContextKey{}, userID)
				next.ServeHTTP(w, r.WithContext(ctx))
				return
			}
		}

		// 2. Otherwise verify Clerk RS256 JWKS token if Clerk is active
		if s.auth == nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid or expired authentication token"})
			return
		}
		claims, err := s.auth.Verify(r.Context(), token)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid or expired authentication token"})
			return
		}
		err = s.database.QueryRow(r.Context(),
			`SELECT id::text FROM users WHERE auth_provider = 'clerk' AND auth_provider_id = $1`,
			claims.Subject,
		).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			if s.clerkDirectory == nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "User provisioning is not configured"})
				return
			}
			clerkUser, lookupErr := s.clerkDirectory.GetUser(r.Context(), claims.Subject)
			if lookupErr != nil {
				s.logger.Error("clerk_user_lookup_failed", "error", lookupErr)
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to initialize user profile"})
				return
			}
			if clerkUser.ID != claims.Subject {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to initialize user profile"})
				return
			}
			userID, err = userstore.ProvisionClerkUser(r.Context(), s.database, clerkUser)
			if err != nil {
				if errors.Is(err, userstore.ErrAuthProviderCollision) {
					writeJSON(w, http.StatusConflict, map[string]string{"error": "The Clerk account conflicts with an existing user"})
					return
				}
				var databaseError *pgconn.PgError
				if errors.As(err, &databaseError) && databaseError.Code == "23505" {
					writeJSON(w, http.StatusConflict, map[string]string{"error": "The Clerk account conflicts with an existing user"})
					return
				}
				s.logger.Error("clerk_user_provision_failed", "error", err)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to initialize user profile"})
				return
			}
			err = nil
		}
		if err != nil {
			s.logger.Error("authenticated_user_lookup_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to authenticate user"})
			return
		}
		ctx := context.WithValue(r.Context(), userIDContextKey{}, userID)
		next.ServeHTTP(w, r.WithContext(ctx))
	}
}

func requestUserID(r *http.Request) string {
	userID, _ := r.Context().Value(userIDContextKey{}).(string)
	return userID
}

func decodeRequest(w http.ResponseWriter, r *http.Request, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid JSON request"})
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request must contain one JSON object"})
		return false
	}
	return true
}

func decodeLargeRequest(w http.ResponseWriter, r *http.Request, destination any, limit int64) bool {
	r.Body = http.MaxBytesReader(w, r.Body, limit)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid JSON request"})
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request must contain one JSON object"})
		return false
	}
	return true
}

type profileResponse struct {
	ID                   string    `json:"id"`
	Email                string    `json:"email"`
	FirstName            string    `json:"firstName"`
	LastName             string    `json:"lastName"`
	Phone                string    `json:"phone"`
	Country              string    `json:"country"`
	DateOfBirth          string    `json:"dateOfBirth"`
	EmailVerified        bool      `json:"emailVerified"`
	OnboardingCompleted  bool      `json:"onboardingCompleted"`
	KYCStatus            string    `json:"kycStatus"`
	KYCRegion            string    `json:"kycRegion"`
	LivenessStatus       string    `json:"livenessStatus"`
	HasCollectionAccount bool      `json:"hasCollectionAccount"`
	CreatedAt            time.Time `json:"createdAt"`
}

func (s *Server) getProfile(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	var profile profileResponse
	var hasCollection bool
	err := s.database.QueryRow(r.Context(), `
		SELECT u.id::text, u.email, u.first_name, u.last_name, u.phone, u.country,
		       COALESCE(u.date_of_birth::text, ''),
		       u.email_verified, u.onboarding_completed, u.created_at,
		       COALESCE(k.status, 'unverified'),
		       COALESCE(k.kyc_region, CASE WHEN u.country = 'NG' THEN 'NG' ELSE 'INTL' END),
		       COALESCE(k.liveness_status, 'not_started'),
		       EXISTS(SELECT 1 FROM collection_accounts ca WHERE ca.user_id = u.id AND ca.status = 'active')
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.id = $1`,
		uid,
	).Scan(
		&profile.ID, &profile.Email, &profile.FirstName, &profile.LastName, &profile.Phone,
		&profile.Country, &profile.DateOfBirth, &profile.EmailVerified, &profile.OnboardingCompleted, &profile.CreatedAt,
		&profile.KYCStatus, &profile.KYCRegion, &profile.LivenessStatus, &hasCollection,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("profile_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load profile"})
		return
	}
	profile.HasCollectionAccount = hasCollection

	var rulesCnt, walletsCnt, benCnt int
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*) FROM allocation_rules WHERE user_id = $1`, uid).Scan(&rulesCnt)
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*) FROM savings_wallets WHERE user_id = $1`, uid).Scan(&walletsCnt)
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*) FROM beneficiaries WHERE user_id = $1`, uid).Scan(&benCnt)

	profileCompleted := strings.TrimSpace(profile.FirstName) != "" && strings.TrimSpace(profile.LastName) != "" && strings.TrimSpace(profile.Country) != ""
	kycVerified := profile.KYCStatus == "verified"

	nextAction := "ready"
	switch {
	case !profile.EmailVerified:
		nextAction = "verify_email"
	case !profileCompleted:
		nextAction = "complete_profile"
	case !kycVerified:
		nextAction = "complete_kyc"
	case !hasCollection:
		nextAction = "provision_salary_account"
	case rulesCnt == 0:
		nextAction = "create_split_rules"
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"id":                   profile.ID,
		"email":                profile.Email,
		"firstName":            profile.FirstName,
		"lastName":             profile.LastName,
		"phone":                profile.Phone,
		"country":              profile.Country,
		"dateOfBirth":          profile.DateOfBirth,
		"emailVerified":        profile.EmailVerified,
		"onboardingCompleted":  profile.OnboardingCompleted,
		"kycStatus":            profile.KYCStatus,
		"kycRegion":            profile.KYCRegion,
		"livenessStatus":       profile.LivenessStatus,
		"hasCollectionAccount": hasCollection,
		"createdAt":            profile.CreatedAt,
		"onboardingStatus": map[string]any{
			"emailVerified":        profile.EmailVerified,
			"profileCompleted":     profileCompleted,
			"kycVerified":          kycVerified,
			"hasCollectionAccount": hasCollection,
			"rulesCount":           rulesCnt,
			"walletsCount":         walletsCnt,
			"beneficiariesCount":   benCnt,
			"nextAction":           nextAction,
		},
	})
}

type profileUpdateRequest struct {
	FirstName           *string `json:"firstName"`
	LastName            *string `json:"lastName"`
	Phone               *string `json:"phone"`
	Country             *string `json:"country"`
	DateOfBirth         *string `json:"dateOfBirth"`
	OnboardingCompleted *bool   `json:"onboardingCompleted"`
}

func (s *Server) updateProfile(w http.ResponseWriter, r *http.Request) {
	var input profileUpdateRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.FirstName == nil && input.LastName == nil && input.Phone == nil && input.Country == nil &&
		input.DateOfBirth == nil && input.OnboardingCompleted == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "At least one profile field is required"})
		return
	}
	if input.FirstName != nil && (len(strings.TrimSpace(*input.FirstName)) == 0 || len(*input.FirstName) > 80) ||
		input.LastName != nil && (len(strings.TrimSpace(*input.LastName)) == 0 || len(*input.LastName) > 80) ||
		input.Phone != nil && len(*input.Phone) > 20 ||
		input.Country != nil && !countryCodePattern.MatchString(*input.Country) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid profile fields"})
		return
	}
	if input.Phone != nil && strings.TrimSpace(*input.Phone) != "" && !validatePhoneNumber(*input.Phone) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid phone number format"})
		return
	}
	if input.DateOfBirth != nil && strings.TrimSpace(*input.DateOfBirth) != "" {
		if err := validateDateOfBirth(*input.DateOfBirth); err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
	}
	var profile profileResponse
	err := s.database.QueryRow(r.Context(), `
		UPDATE users
		SET first_name = COALESCE($1, first_name),
		    last_name = COALESCE($2, last_name),
		    phone = COALESCE($3, phone),
		    country = COALESCE($4, country),
		    onboarding_completed = COALESCE($5, onboarding_completed),
		    date_of_birth = CASE WHEN $6 THEN NULLIF($7, '')::date ELSE date_of_birth END,
		    updated_at = NOW()
		WHERE id = $8
		RETURNING id::text, email, first_name, last_name, phone, country, COALESCE(date_of_birth::text, ''),
		          email_verified, onboarding_completed, created_at`,
		trimmed(input.FirstName), trimmed(input.LastName), trimmed(input.Phone), upper(input.Country),
		input.OnboardingCompleted, input.DateOfBirth != nil, trimmed(input.DateOfBirth), requestUserID(r),
	).Scan(
		&profile.ID, &profile.Email, &profile.FirstName, &profile.LastName, &profile.Phone,
		&profile.Country, &profile.DateOfBirth, &profile.EmailVerified, &profile.OnboardingCompleted, &profile.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("profile_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update profile"})
		return
	}
	if input.Country != nil {
		reg := "INTL"
		if strings.EqualFold(*input.Country, "NG") {
			reg = "NG"
		}
		_, _ = s.database.Exec(r.Context(), `UPDATE kyc_records SET kyc_region = $1, updated_at = NOW() WHERE user_id = $2 AND status IN ('unverified', 'rejected')`, reg, profile.ID)
	}
	writeJSON(w, http.StatusOK, profile)
}

type changePasswordRequest struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
	ConfirmPassword string `json:"confirmPassword"`
}

func (s *Server) changePassword(w http.ResponseWriter, r *http.Request) {
	var input changePasswordRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.CurrentPassword == "" || len(input.NewPassword) < 8 || len(input.NewPassword) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Current password and a valid new password (8+ chars) are required"})
		return
	}
	if input.ConfirmPassword != "" && input.NewPassword != input.ConfirmPassword {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "New passwords do not match"})
		return
	}

	uid := requestUserID(r)
	var email, storedHash string
	if err := s.database.QueryRow(r.Context(), `SELECT email, password_hash FROM users WHERE id = $1`, uid).
		Scan(&email, &storedHash); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}
	if !security.VerifyPassword(input.CurrentPassword, storedHash) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Current password is incorrect"})
		return
	}
	newHash, err := security.HashPassword(input.NewPassword)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	var newVersion int
	if err := s.database.QueryRow(r.Context(), `
		UPDATE users SET password_hash = $1, token_version = token_version + 1, updated_at = NOW()
		WHERE id = $2 RETURNING token_version`,
		newHash, uid,
	).Scan(&newVersion); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update password"})
		return
	}
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', $2, 'password_changed', 'user', $3, '{}'::jsonb)`, uid, email, uid)
	if s.notifier != nil {
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   uid,
			Email:    email,
			Category: "password_changed",
			Title:    "Password Updated",
			Message:  "Your PaySplit password has been changed successfully.",
		})
	}
	var newToken string
	if s.sessionSecret != "" {
		newToken, _ = security.SignJWT(security.SessionClaims{
			Subject:      uid,
			Email:        email,
			Role:         "user",
			TokenVersion: newVersion,
		}, s.sessionSecret, 24*time.Hour)
	}
	writeJSON(w, http.StatusOK, map[string]any{"updated": true, "token": newToken})
}

func (s *Server) getNotificationPreferences(w http.ResponseWriter, r *http.Request) {
	var raw []byte
	if err := s.database.QueryRow(r.Context(), `SELECT notification_preferences FROM users WHERE id = $1`, requestUserID(r)).Scan(&raw); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}
	prefs := map[string]bool{
		"monthlySplitSummaryEmail": true,
		"upcomingSalaryAlerts":     true,
		"allocationFailureAlerts":  true,
		"walletGoalReminders":      true,
		"inAppActivityUpdates":     true,
	}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &prefs)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"preferences": prefs,
		"mandatoryCategories": []string{
			"email_verification",
			"password_changed",
			"kyc_status_update",
			"transfer_failure",
		},
	})
}

func (s *Server) updateNotificationPreferences(w http.ResponseWriter, r *http.Request) {
	var input map[string]bool
	if !decodeRequest(w, r, &input) {
		return
	}
	raw, err := json.Marshal(input)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid preferences payload"})
		return
	}
	var updated []byte
	if err := s.database.QueryRow(r.Context(), `
		UPDATE users SET notification_preferences = COALESCE(notification_preferences, '{}'::jsonb) || $1::jsonb, updated_at = NOW()
		WHERE id = $2 RETURNING notification_preferences`,
		string(raw), requestUserID(r),
	).Scan(&updated); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update notification preferences"})
		return
	}
	var prefs map[string]bool
	_ = json.Unmarshal(updated, &prefs)
	writeJSON(w, http.StatusOK, map[string]any{"preferences": prefs})
}

func (s *Server) exportUserData(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	var email, firstName, lastName, phone, country string
	if err := s.database.QueryRow(r.Context(), `SELECT email, first_name, last_name, phone, country FROM users WHERE id = $1`, uid).
		Scan(&email, &firstName, &lastName, &phone, &country); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}
	rules, _ := s.loadRules(r.Context(), uid)
	recon, _ := ledger.ReconcileUserBalances(r.Context(), s.database, uid)
	writeJSON(w, http.StatusOK, map[string]any{
		"exportedAt": time.Now().UTC().Format(time.RFC3339),
		"profile": map[string]any{
			"id": uid, "email": email, "firstName": firstName, "lastName": lastName, "phone": phone, "country": country,
		},
		"rules":          rules,
		"reconciliation": recon,
	})
}

func (s *Server) getDashboard(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	recon, err := ledger.ReconcileUserBalances(r.Context(), s.database, uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to reconcile account balances"})
		return
	}

	var country string
	var emailVerified bool
	_ = s.database.QueryRow(r.Context(), `SELECT country, email_verified FROM users WHERE id = $1`, uid).Scan(&country, &emailVerified)
	if country == "" {
		country = "NG"
	}

	var kycStatus, kycRegion, ngIdType, rejectionReason string
	err = s.database.QueryRow(r.Context(), `
		SELECT COALESCE(status, 'unverified'),
		       COALESCE(kyc_region, CASE WHEN $2 = 'NG' THEN 'NG' ELSE 'INTL' END),
		       COALESCE(ng_id_type, 'both'),
		       COALESCE(rejection_reason, '')
		FROM kyc_records WHERE user_id = $1`, uid, country,
	).Scan(&kycStatus, &kycRegion, &ngIdType, &rejectionReason)
	if errors.Is(err, pgx.ErrNoRows) {
		kycStatus = "unverified"
		if country == "NG" {
			kycRegion = "NG"
		} else {
			kycRegion = "INTL"
		}
		ngIdType = "both"
	}

	var employerName string
	var expectedSalaryKobo int64
	var payDay int
	var autoSplitEnabled bool
	err = s.database.QueryRow(r.Context(), `
		SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled
		FROM salary_profiles WHERE user_id = $1`, uid,
	).Scan(&employerName, &expectedSalaryKobo, &payDay, &autoSplitEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		payDay = 25
		autoSplitEnabled = true
	}

	now := time.Now().UTC()
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)

	var periodSalaryKobo, totalAllocatedPeriodKobo int64
	_ = s.database.QueryRow(r.Context(), `
		SELECT COALESCE(SUM(gross_amount_kobo), 0)::bigint,
		       COALESCE(SUM(allocated_amount_kobo), 0)::bigint
		FROM salary_cycles WHERE user_id = $1 AND received_at >= $2`,
		uid, monthStart,
	).Scan(&periodSalaryKobo, &totalAllocatedPeriodKobo)

	var hasMonthCycle bool
	_ = s.database.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM salary_cycles WHERE user_id = $1 AND received_at >= $2)`, uid, monthStart).Scan(&hasMonthCycle)
	nextDate, awaited := computeSalaryScheduleMeta(payDay, hasMonthCycle)

	var ca map[string]any
	var caID, caBank, caNum, caName, caStatus, caSlug string
	if err := s.database.QueryRow(r.Context(), `
		SELECT id::text, bank_name, account_number, account_name, status, COALESCE(bank_slug, '')
		FROM collection_accounts WHERE user_id = $1 AND status = 'active' LIMIT 1`, uid).
		Scan(&caID, &caBank, &caNum, &caName, &caStatus, &caSlug); err == nil {
		ca = map[string]any{
			"id":             caID,
			"bank_name":      caBank,
			"account_number": caNum,
			"account_name":   caName,
			"bank_slug":      caSlug,
			"bankName":       caBank,
			"accountNumber":  caNum,
			"accountName":    caName,
			"bankSlug":       caSlug,
			"status":         caStatus,
		}
	}

	// Wallets summary for dashboard
	wallets := make([]map[string]any, 0)
	if wRows, wErr := s.database.Query(r.Context(), `
		SELECT id::text, name, category, COALESCE(description, ''), COALESCE(accent_color, 'green'),
		       target_kobo, balance_kobo, status
		FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC`, uid); wErr == nil {
		defer wRows.Close()
		for wRows.Next() {
			var wid, wname, wcat, wdesc, wacc, wstat string
			var wtarg, wbal int64
			if wRows.Scan(&wid, &wname, &wcat, &wdesc, &wacc, &wtarg, &wbal, &wstat) == nil {
				if wacc == "" || wacc == "emerald" {
					wacc = "green"
				}
				wallets = append(wallets, map[string]any{
					"id": wid, "name": wname, "category": wcat, "description": wdesc,
					"accentColor": wacc, "targetKobo": wtarg, "balanceKobo": wbal, "status": wstat,
				})
			}
		}
	}

	allRules, _ := s.loadRules(r.Context(), uid)
	activeRules := make([]allocationRuleResponse, 0)
	for _, rule := range allRules {
		if rule.IsActive {
			activeRules = append(activeRules, rule)
		}
	}

	cycles, _ := s.querySalaryCycles(r.Context(), uid, 5)
	txs, _, _ := s.queryTransactions(r.Context(), uid, txFilter{Limit: 8})

	var unreadCount int
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM notifications WHERE user_id = $1 AND read_at IS NULL`, uid).Scan(&unreadCount)

	recentNotifs := make([]map[string]any, 0)
	if nRows, nErr := s.database.Query(r.Context(), `
		SELECT id::text, category, title, message, read_at, created_at
		FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 5`, uid); nErr == nil {
		defer nRows.Close()
		for nRows.Next() {
			var nid, ncat, ntitle, nmsg string
			var nread *time.Time
			var ncreated time.Time
			if nRows.Scan(&nid, &ncat, &ntitle, &nmsg, &nread, &ncreated) == nil {
				recentNotifs = append(recentNotifs, map[string]any{
					"id": nid, "category": ncat, "title": ntitle, "message": nmsg,
					"readAt": nread, "createdAt": ncreated,
				})
			}
		}
	}

	var eligibleCount int
	var eligibleTotalKobo int64
	var nextCycleID *string
	_ = s.database.QueryRow(r.Context(), `
		SELECT COUNT(*)::int, COALESCE(SUM(remaining_amount_kobo), 0)::bigint
		FROM salary_cycles
		WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed') AND remaining_amount_kobo > 0`,
		uid,
	).Scan(&eligibleCount, &eligibleTotalKobo)
	var firstCycle string
	if s.database.QueryRow(r.Context(), `
		SELECT id::text FROM salary_cycles
		WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed') AND remaining_amount_kobo > 0
		ORDER BY received_at ASC LIMIT 1`, uid).Scan(&firstCycle) == nil {
		nextCycleID = &firstCycle
	}

	var rejPtr *string
	if rejectionReason != "" {
		rejPtr = &rejectionReason
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"userFlags": map[string]any{
			"country":       country,
			"emailVerified": emailVerified,
		},
		"balances": map[string]any{
			"totalIncomingSalaryKobo":      recon.ExternalFundingKobo,
			"periodSalaryReceivedKobo":     periodSalaryKobo,
			"collectionAccountBalanceKobo": recon.CollectionKobo,
			"savingsBalanceKobo":           recon.SavingsKobo,
			"allocationInProgressKobo":     recon.AllocationClearingKobo,
			"totalDistributedKobo":         recon.ExternalDisbursementKobo,
			"ledgerBalanced":               recon.EquationBalanced && recon.EntriesBalanced,
		},
		"salaryProfile": map[string]any{
			"employerName":          employerName,
			"expectedSalaryKobo":    expectedSalaryKobo,
			"payDayOfMonth":         payDay,
			"autoSplitEnabled":      autoSplitEnabled,
			"nextExpectedDate":      nextDate,
			"expectedSplitDate":     nextDate,
			"isExpectedDateAwaited": awaited,
		},
		"kyc": map[string]any{
			"status":          kycStatus,
			"kycRegion":       kycRegion,
			"ngIdType":        ngIdType,
			"rejectionReason": rejPtr,
		},
		"collectionAccount":   ca,
		"wallets":             wallets,
		"activeRules":         activeRules,
		"recentCycles":        cycles,
		"recentTransactions":  txs,
		"recentNotifications": recentNotifs,
		"unreadNotifications": unreadCount,
		"eligibleManualSplit": map[string]any{
			"count":           eligibleCount,
			"totalAmountKobo": eligibleTotalKobo,
			"nextCycleId":     nextCycleID,
		},
		"salaryBalanceKobo":          recon.CollectionKobo,
		"periodSalaryReceivedKobo":   periodSalaryKobo,
		"totalAllocatedKobo":         totalAllocatedPeriodKobo,
		"totalWalletBalanceKobo":     recon.SavingsKobo,
		"remainingSalaryBalanceKobo": recon.CollectionKobo,
		"totalExternalDisbursedKobo": recon.ExternalDisbursementKobo,
		"nextExpectedDate":           nextDate,
		"isExpectedDateAwaited":      awaited,
		"payDayOfMonth":              payDay,
		"kycStatus":                  kycStatus,
		"reconciliation":             recon,
	})
}

type salaryProfileResponse struct {
	EmployerName          string `json:"employerName"`
	ExpectedSalaryKobo    int64  `json:"expectedSalaryKobo"`
	PayDayOfMonth         int    `json:"payDayOfMonth"`
	AutoSplitEnabled      bool   `json:"autoSplitEnabled"`
	NextExpectedDate      string `json:"nextExpectedDate"`
	IsExpectedDateAwaited bool   `json:"isExpectedDateAwaited"`
}

func (s *Server) getSalaryProfile(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	var profile salaryProfileResponse
	err := s.database.QueryRow(r.Context(), `
		SELECT COALESCE(sp.employer_name, ''),
		       COALESCE(sp.expected_salary_kobo, 0),
		       COALESCE(sp.pay_day_of_month, 25),
		       COALESCE(sp.auto_split_enabled, TRUE),
		       COALESCE(sp.next_expected_date::text, '')
		FROM users u
		LEFT JOIN salary_profiles sp ON sp.user_id = u.id
		WHERE u.id = $1`,
		uid,
	).Scan(&profile.EmployerName, &profile.ExpectedSalaryKobo, &profile.PayDayOfMonth, &profile.AutoSplitEnabled, &profile.NextExpectedDate)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("salary_profile_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load salary profile"})
		return
	}
	now := time.Now().UTC()
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	var hasCycle bool
	_ = s.database.QueryRow(r.Context(), `SELECT EXISTS(SELECT 1 FROM salary_cycles WHERE user_id = $1 AND received_at >= $2)`, uid, monthStart).Scan(&hasCycle)
	nextDate, awaited := computeSalaryScheduleMeta(profile.PayDayOfMonth, hasCycle)
	profile.NextExpectedDate = nextDate
	profile.IsExpectedDateAwaited = awaited
	writeJSON(w, http.StatusOK, profile)
}

type salaryProfileUpdateRequest struct {
	EmployerName       *string `json:"employerName"`
	ExpectedSalaryKobo *int64  `json:"expectedSalaryKobo"`
	PayDayOfMonth      *int    `json:"payDayOfMonth"`
	AutoSplitEnabled   *bool   `json:"autoSplitEnabled"`
}

func (s *Server) updateSalaryProfile(w http.ResponseWriter, r *http.Request) {
	var input salaryProfileUpdateRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.EmployerName == nil && input.ExpectedSalaryKobo == nil && input.PayDayOfMonth == nil && input.AutoSplitEnabled == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "At least one salary profile field is required"})
		return
	}
	if input.EmployerName != nil && len(*input.EmployerName) > 120 ||
		input.ExpectedSalaryKobo != nil && (*input.ExpectedSalaryKobo < 0 || *input.ExpectedSalaryKobo > 1_000_000_000_000) ||
		input.PayDayOfMonth != nil && (*input.PayDayOfMonth < 1 || *input.PayDayOfMonth > 31) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid salary profile data"})
		return
	}

	tx, err := s.database.Begin(r.Context())
	if err != nil {
		s.logger.Error("salary_profile_update_begin_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var userID string
	var current salaryProfileResponse
	err = tx.QueryRow(r.Context(), `
		SELECT u.id::text, COALESCE(sp.employer_name, ''), COALESCE(sp.expected_salary_kobo, 0),
		       COALESCE(sp.pay_day_of_month, 25), COALESCE(sp.auto_split_enabled, TRUE)
		FROM users u
		LEFT JOIN salary_profiles sp ON sp.user_id = u.id
		WHERE u.id = $1
		FOR UPDATE OF u`,
		requestUserID(r),
	).Scan(&userID, &current.EmployerName, &current.ExpectedSalaryKobo, &current.PayDayOfMonth, &current.AutoSplitEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("salary_profile_read_for_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	if input.EmployerName != nil {
		current.EmployerName = strings.TrimSpace(*input.EmployerName)
	}
	if input.ExpectedSalaryKobo != nil {
		current.ExpectedSalaryKobo = *input.ExpectedSalaryKobo
	}
	if input.PayDayOfMonth != nil {
		current.PayDayOfMonth = *input.PayDayOfMonth
	}
	if input.AutoSplitEnabled != nil {
		current.AutoSplitEnabled = *input.AutoSplitEnabled
	}
	current.NextExpectedDate = nextPayDate(current.PayDayOfMonth)
	_, err = tx.Exec(r.Context(), `
		INSERT INTO salary_profiles (user_id, employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (user_id) DO UPDATE SET employer_name = EXCLUDED.employer_name,
		  expected_salary_kobo = EXCLUDED.expected_salary_kobo, pay_day_of_month = EXCLUDED.pay_day_of_month,
		  auto_split_enabled = EXCLUDED.auto_split_enabled, next_expected_date = EXCLUDED.next_expected_date,
		  updated_at = NOW()`,
		userID, current.EmployerName, current.ExpectedSalaryKobo, current.PayDayOfMonth, current.AutoSplitEnabled, current.NextExpectedDate,
	)
	if err != nil {
		s.logger.Error("salary_profile_write_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("salary_profile_update_commit_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	writeJSON(w, http.StatusOK, current)
}

func (s *Server) getCollectionAccount(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	var id, provider, custCode, acctID, acctNum, acctName, bankName, bankSlug, currency, status string
	var createdAt time.Time
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, provider, provider_customer_code, provider_account_id,
		       account_number, account_name, bank_name, bank_slug, currency, status, created_at
		FROM collection_accounts
		WHERE user_id = $1 AND status = 'active'
		ORDER BY created_at DESC LIMIT 1`, uid).
		Scan(&id, &provider, &custCode, &acctID, &acctNum, &acctName, &bankName, &bankSlug, &currency, &status, &createdAt)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, map[string]any{
			"collectionAccount":    nil,
			"hasCollectionAccount": false,
			"providerConfigured":   s.paystackFull != nil,
		})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load collection account"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"hasCollectionAccount": true,
		"providerConfigured":   s.paystackFull != nil,
		"collectionAccount": map[string]any{
			"id":                   id,
			"provider":             provider,
			"providerCustomerCode": custCode,
			"providerAccountId":    acctID,
			"accountNumber":        acctNum,
			"accountName":          acctName,
			"bankName":             bankName,
			"bankSlug":             bankSlug,
			"account_number":       acctNum,
			"account_name":         acctName,
			"bank_name":            bankName,
			"currency":             currency,
			"status":               status,
			"createdAt":            createdAt,
		},
	})
}

type provisionCollectionRequest struct {
	PreferredBank string `json:"preferredBank"`
}

func (s *Server) provisionCollectionAccount(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)

	var email, firstName, lastName, phone, kycStatus string
	var emailVerified bool
	if err := s.database.QueryRow(r.Context(), `
		SELECT u.email, u.first_name, u.last_name, u.phone, u.email_verified, COALESCE(k.status, 'unverified')
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.id = $1`, uid).
		Scan(&email, &firstName, &lastName, &phone, &emailVerified, &kycStatus); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}

	if !emailVerified {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Verify your email address before provisioning a collection account"})
		return
	}
	if kycStatus != "verified" {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":     fmt.Sprintf("Financial action blocked: KYC verification is required (current status: %s).", kycStatus),
			"code":      "KYC_NOT_VERIFIED",
			"kycStatus": kycStatus,
		})
		return
	}

	// Idempotent check
	var existingID, existingNum, existingName, existingBank, existingSlug, existingStatus string
	if err := s.database.QueryRow(r.Context(), `
		SELECT id::text, account_number, account_name, bank_name, bank_slug, status
		FROM collection_accounts WHERE user_id = $1 AND status = 'active' LIMIT 1`, uid).
		Scan(&existingID, &existingNum, &existingName, &existingBank, &existingSlug, &existingStatus); err == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"alreadyProvisioned": true,
			"collectionAccount": map[string]any{
				"id":             existingID,
				"accountNumber":  existingNum,
				"accountName":    existingName,
				"bankName":       existingBank,
				"bankSlug":       existingSlug,
				"account_number": existingNum,
				"account_name":   existingName,
				"bank_name":      existingBank,
				"currency":       "NGN",
				"status":         existingStatus,
			},
		})
		return
	}

	if s.paystackFull == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "Monnify sandbox credentials are required to provision virtual salary accounts",
			"code":  "PROVIDER_CREDENTIALS_MISSING",
		})
		return
	}

	var body provisionCollectionRequest
	if r.ContentLength > 0 {
		if !decodeRequest(w, r, &body) {
			return
		}
	}

	// Reuse a previously persisted Monnify account reference (e.g. from an
	// earlier partial attempt) so retries never create duplicate customers.
	var existingCustomerCode string
	_ = s.database.QueryRow(r.Context(), `
		SELECT COALESCE(provider_customer_code, '') FROM collection_accounts WHERE user_id = $1 LIMIT 1`,
		uid).Scan(&existingCustomerCode)

	dva, err := s.paystackFull.CreateDedicatedAccount(r.Context(), paystack.DedicatedAccountInput{
		Email:         email,
		FirstName:     firstName,
		LastName:      lastName,
		Phone:         phone,
		PreferredBank: body.PreferredBank,
		CustomerCode:  existingCustomerCode,
	})
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error(), "code": "PROVIDER_API_ERROR"})
		return
	}

	bankSlug := fallbackStr(dva.BankCode, "test-bank")
	var id string
	err = s.database.QueryRow(r.Context(), `
		INSERT INTO collection_accounts (
			user_id, provider, provider_customer_code, provider_account_id,
			account_number, account_name, bank_name, bank_slug, currency, status
		)
		VALUES ($1, 'monnify', $2, $3, $4, $5, $6, $7, 'NGN', 'active')
		ON CONFLICT (user_id) DO UPDATE SET
			provider_customer_code = EXCLUDED.provider_customer_code,
			provider_account_id = EXCLUDED.provider_account_id,
			account_number = EXCLUDED.account_number,
			account_name = EXCLUDED.account_name,
			bank_name = EXCLUDED.bank_name,
			bank_slug = EXCLUDED.bank_slug,
			currency = EXCLUDED.currency,
			status = 'active',
			updated_at = NOW()
		RETURNING id::text`,
		uid, dva.ProviderCustomerID, dva.ProviderAccountID,
		dva.AccountNumber, dva.AccountName, dva.BankName, bankSlug,
	).Scan(&id)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to save dedicated virtual account"})
		return
	}
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', $2, 'collection_account_provisioned', 'collection_account', $3, $4::jsonb)`,
		uid, email, id, fmt.Sprintf(`{"bankName":%q}`, dva.BankName),
	)

	writeJSON(w, http.StatusCreated, map[string]any{
		"collectionAccount": map[string]any{
			"id":             id,
			"provider":       "monnify",
			"accountNumber":  dva.AccountNumber,
			"accountName":    dva.AccountName,
			"bankName":       dva.BankName,
			"bankSlug":       bankSlug,
			"account_number": dva.AccountNumber,
			"account_name":   dva.AccountName,
			"bank_name":      dva.BankName,
			"currency":       "NGN",
			"status":         "active",
		},
	})
}

type requeryCollectionRequest struct {
	ProviderReference string `json:"providerReference"`
}

func (s *Server) requeryCollectionAccount(w http.ResponseWriter, r *http.Request) {
	if s.paystackFull == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "Payment provider is not configured",
			"code":  "PROVIDER_CREDENTIALS_MISSING",
		})
		return
	}
	uid := requestUserID(r)
	var input requeryCollectionRequest
	if r.ContentLength > 0 {
		if !decodeRequest(w, r, &input) {
			return
		}
	}

	var caID, acctNum, bankSlug string
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, account_number, bank_slug FROM collection_accounts WHERE user_id = $1 AND status = 'active' LIMIT 1`,
		uid,
	).Scan(&caID, &acctNum, &bankSlug)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "No active collection account found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to lookup collection account"})
		return
	}

	ref := strings.TrimSpace(input.ProviderReference)
	if ref != "" {
		verified, vErr := s.paystackFull.VerifyIncomingPayment(r.Context(), ref)
		if vErr != nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": vErr.Error()})
			return
		}
		if verified.Status != "success" || verified.AmountKobo <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": fmt.Sprintf("Provider transaction is not settled (status: %s).", verified.Status)})
			return
		}
		if verified.Channel != "" && verified.Channel != "reserved_account" && verified.Channel != "dedicated_nuban" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Transaction channel is not a reserved virtual account bank transfer."})
			return
		}
		if verified.AccountNumber != "" && verified.AccountNumber != acctNum {
			writeJSON(w, http.StatusForbidden, map[string]string{"error": "Transaction receiver account does not match your collection account."})
			return
		}
		if s.splits == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
			return
		}
		res, recErr := s.splits.RecordIncomingSalaryPayment(r.Context(), splits.IncomingSalaryInput{
			UserID:              uid,
			CollectionAccountID: caID,
			ProviderReference:   verified.Reference,
			GrossAmountKobo:     verified.AmountKobo,
			SenderName:          fallbackStr(verified.SenderName, "Incoming Transfer"),
			SenderBank:          verified.SenderBank,
		})
		if recErr != nil {
			s.writeDomainError(w, recErr)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"verified":  true,
			"requeried": false,
			"result":    res,
		})
		return
	}

	if err := s.paystackFull.RequeryDedicatedAccount(r.Context(), acctNum, bankSlug, time.Now().UTC().Format("2006-01-02")); err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"verified":      false,
		"requeried":     true,
		"accountNumber": acctNum,
		"message":       "Collection account requeried. Confirmed bank transfers arrive asynchronously via webhook.",
	})
}

func computeSalaryScheduleMeta(payDay int, hasCurrentMonthCycle bool) (string, bool) {
	now := time.Now().UTC()
	year, month, day := now.Date()
	clamp := func(y int, m time.Month, d int) int {
		last := time.Date(y, m+1, 0, 0, 0, 0, 0, time.UTC).Day()
		if d > last {
			return last
		}
		return d
	}
	thisMonth := time.Date(year, month, clamp(year, month, payDay), 0, 0, 0, 0, time.UTC)
	today := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	awaited := !today.Before(thisMonth) && !hasCurrentMonthCycle

	target := thisMonth
	if target.Before(today) || (target.Equal(today) && hasCurrentMonthCycle) {
		nextMonthFirst := time.Date(year, month+1, 1, 0, 0, 0, 0, time.UTC)
		target = time.Date(nextMonthFirst.Year(), nextMonthFirst.Month(), clamp(nextMonthFirst.Year(), nextMonthFirst.Month(), payDay), 0, 0, 0, 0, time.UTC)
	}
	return target.Format("2006-01-02"), awaited
}

func trimmed(value *string) *string {
	if value == nil {
		return nil
	}
	result := strings.TrimSpace(*value)
	return &result
}

func upper(value *string) *string {
	if value == nil {
		return nil
	}
	result := strings.ToUpper(*value)
	return &result
}

func nextPayDate(day int) string {
	d, _ := computeSalaryScheduleMeta(day, false)
	return d
}
