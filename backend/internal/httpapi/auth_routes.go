package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
)

type registerRequest struct {
	Email           string `json:"email"`
	Password        string `json:"password"`
	ConfirmPassword string `json:"confirmPassword"`
	FirstName       string `json:"firstName"`
	LastName        string `json:"lastName"`
	Phone           string `json:"phone"`
	Country         string `json:"country"`
}

func (s *Server) registerUser(w http.ResponseWriter, r *http.Request) {
	if s.sessionSecret == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Local authentication is disabled when session signing is not configured"})
		return
	}
	var input registerRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	input.Email = strings.ToLower(strings.TrimSpace(input.Email))
	input.FirstName = strings.TrimSpace(input.FirstName)
	input.LastName = strings.TrimSpace(input.LastName)
	input.Phone = strings.TrimSpace(input.Phone)
	input.Country = strings.ToUpper(strings.TrimSpace(input.Country))
	if input.Country == "" {
		input.Country = "NG"
	}

	parsedMail, err := mail.ParseAddress(input.Email)
	if err != nil || !strings.EqualFold(parsedMail.Address, input.Email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Valid email address is required"})
		return
	}
	if len(input.Password) < 8 || len(input.Password) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Password must be between 8 and 128 characters"})
		return
	}
	if input.ConfirmPassword != "" && input.Password != input.ConfirmPassword {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Passwords do not match"})
		return
	}
	if len(input.FirstName) < 1 || len(input.LastName) < 1 || !countryCodePattern.MatchString(input.Country) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "First name, last name, and valid 2-letter country code are required"})
		return
	}
	if !validatePhoneNumber(input.Phone) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "A valid phone number is required"})
		return
	}

	passwordHash, err := security.HashPassword(input.Password)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	tx, err := s.database.Begin(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to register user"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var userID string
	var tokenVersion int
	err = tx.QueryRow(r.Context(), `
		INSERT INTO users (
			email, password_hash, first_name, last_name, phone, country,
			email_verified, onboarding_completed, auth_provider, auth_provider_id, role
		)
		VALUES ($1, $2, $3, $4, $5, $6, FALSE, FALSE, 'local', $7, 'user')
		RETURNING id::text, token_version`,
		input.Email, passwordHash, input.FirstName, input.LastName, input.Phone, input.Country, "local:"+input.Email,
	).Scan(&userID, &tokenVersion)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "An account with this email already exists"})
			return
		}
		s.logger.Error("register_user_insert_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to create user account"})
		return
	}

	kycRegion := "INTL"
	if input.Country == "NG" {
		kycRegion = "NG"
	}
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO kyc_records (user_id, status, kyc_region, liveness_status)
		VALUES ($1, 'unverified', $2, 'not_started')
		ON CONFLICT (user_id) DO NOTHING`, userID, kycRegion); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to initialize user records"})
		return
	}
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO salary_profiles (user_id, employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date)
		VALUES ($1, '', 0, 25, TRUE, $2)
		ON CONFLICT (user_id) DO NOTHING`, userID, nextPayDate(25)); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to initialize salary profile"})
		return
	}
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO savings_wallets (user_id, name, category, target_kobo, balance_kobo, status)
		VALUES ($1, 'Primary Savings Wallet', 'Savings', 0, 0, 'active')`, userID); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to initialize default wallet"})
		return
	}
	if _, err := ledger.EnsureUserFinancialAccounts(r.Context(), tx, userID); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to initialize ledger accounts"})
		return
	}

	verificationCode := security.GenerateNumericCode(6)
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO auth_tokens (user_id, token_type, token_hash, expires_at)
		VALUES ($1, 'email_verification', $2, NOW() + INTERVAL '24 hours')`,
		userID, security.Sha256Hex(verificationCode),
	); err != nil {
		s.logger.Error("register_verification_token_insert_failed", "error", err)
	}
	if _, err := tx.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', $2, 'user_registered', 'user', $4, $3::jsonb)`,
		userID, input.Email, fmt.Sprintf(`{"country":%q}`, input.Country), userID,
	); err != nil {
		s.logger.Error("register_audit_insert_failed", "error", err)
	}

	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("register_tx_commit_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to complete registration"})
		return
	}

	if s.notifier != nil {
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   userID,
			Email:    input.Email,
			Category: "email_verification",
			Title:    "Verify Your PaySplit Email",
			Message:  fmt.Sprintf("Your PaySplit verification code is %s. Enter this code in your dashboard to verify your email address.", verificationCode),
		})
	}

	token, err := security.SignJWT(security.SessionClaims{
		Subject:      userID,
		Email:        input.Email,
		Role:         "user",
		TokenVersion: tokenVersion,
	}, s.sessionSecret, 24*time.Hour)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to issue session token"})
		return
	}

	emailDeliveryMode := "in_app_sandbox"
	if s.notifier != nil && s.notifier.IsEmailConfigured() {
		emailDeliveryMode = "resend"
	}
	resp := map[string]any{
		"token":                     token,
		"requiresEmailVerification": true,
		"emailDeliveryMode":         emailDeliveryMode,
		"user": map[string]any{
			"id":            userID,
			"email":         input.Email,
			"firstName":     input.FirstName,
			"lastName":      input.LastName,
			"country":       input.Country,
			"emailVerified": false,
		},
	}
	if s.appEnv != "production" {
		resp["verificationCodePreview"] = verificationCode
		resp["sandboxCode"] = verificationCode
	}
	writeJSON(w, http.StatusCreated, resp)
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (s *Server) loginUser(w http.ResponseWriter, r *http.Request) {
	if s.sessionSecret == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Local authentication is not available"})
		return
	}
	var input loginRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if email == "" || input.Password == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Email and password are required"})
		return
	}

	var id, passwordHash, firstName, lastName, country string
	var emailVerified bool
	var tokenVersion int
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, password_hash, first_name, last_name, country, email_verified, token_version
		FROM users WHERE LOWER(email) = LOWER($1) AND role = 'user'`,
		email,
	).Scan(&id, &passwordHash, &firstName, &lastName, &country, &emailVerified, &tokenVersion)
	if errors.Is(err, pgx.ErrNoRows) || !security.VerifyPassword(input.Password, passwordHash) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid email or password"})
		return
	}
	if err != nil {
		s.logger.Error("login_user_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to sign in"})
		return
	}

	token, err := security.SignJWT(security.SessionClaims{
		Subject:      id,
		Email:        email,
		Role:         "user",
		TokenVersion: tokenVersion,
	}, s.sessionSecret, 24*time.Hour)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to issue session token"})
		return
	}

	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', $2, 'user_login', 'user', $3, '{}'::jsonb)`,
		id, email, id,
	)

	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"user": map[string]any{
			"id":            id,
			"email":         email,
			"firstName":     firstName,
			"lastName":      lastName,
			"country":       country,
			"emailVerified": emailVerified,
		},
	})
}

func (s *Server) logoutUser(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	_, _ = s.database.Exec(r.Context(), `UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`, uid)
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', 'user_logout', 'user', $2, '{}'::jsonb)`, uid, uid)
	writeJSON(w, http.StatusOK, map[string]bool{"loggedOut": true})
}

type verifyEmailRequest struct {
	Code string `json:"code"`
}

func (s *Server) verifyEmail(w http.ResponseWriter, r *http.Request) {
	var input verifyEmailRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	code := strings.TrimSpace(input.Code)
	if len(code) < 4 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Verification code is required"})
		return
	}
	uid := requestUserID(r)
	hashed := security.Sha256Hex(code)

	var tokenID string
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text FROM auth_tokens
		WHERE user_id = $1 AND token_type = 'email_verification' AND token_hash = $2
		  AND used_at IS NULL AND expires_at > NOW()
		ORDER BY created_at DESC LIMIT 1`,
		uid, hashed,
	).Scan(&tokenID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid or expired verification code"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to verify email"})
		return
	}

	_, _ = s.database.Exec(r.Context(), `UPDATE auth_tokens SET used_at = NOW() WHERE id = $1`, tokenID)
	_, _ = s.database.Exec(r.Context(), `UPDATE users SET email_verified = TRUE, updated_at = NOW() WHERE id = $1`, uid)
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', 'email_verified', 'user', $2, '{}'::jsonb)`, uid, uid)

	writeJSON(w, http.StatusOK, map[string]bool{"emailVerified": true})
}

func (s *Server) resendVerification(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	var email string
	var verified bool
	if err := s.database.QueryRow(r.Context(), `SELECT email, email_verified FROM users WHERE id = $1`, uid).
		Scan(&email, &verified); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}
	if verified {
		writeJSON(w, http.StatusOK, map[string]any{"sent": false, "message": "Email is already verified"})
		return
	}
	code := security.GenerateNumericCode(6)
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO auth_tokens (user_id, token_type, token_hash, expires_at)
		VALUES ($1, 'email_verification', $2, NOW() + INTERVAL '24 hours')`,
		uid, security.Sha256Hex(code),
	)
	if s.notifier != nil {
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   uid,
			Email:    email,
			Category: "email_verification",
			Title:    "Your PaySplit Email Verification Code",
			Message:  fmt.Sprintf("Your PaySplit verification code is %s.", code),
		})
	}
	emailDeliveryMode := "in_app_sandbox"
	if s.notifier != nil && s.notifier.IsEmailConfigured() {
		emailDeliveryMode = "resend"
	}
	resp := map[string]any{
		"sent":              true,
		"emailDeliveryMode": emailDeliveryMode,
	}
	if s.appEnv != "production" {
		resp["verificationCodePreview"] = code
		resp["sandboxCode"] = code
	}
	writeJSON(w, http.StatusOK, resp)
}

type forgotPasswordRequest struct {
	Email string `json:"email"`
}

func (s *Server) forgotPassword(w http.ResponseWriter, r *http.Request) {
	var input forgotPasswordRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	if email == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Email is required"})
		return
	}

	var uid string
	err := s.database.QueryRow(r.Context(), `SELECT id::text FROM users WHERE LOWER(email) = LOWER($1) AND role = 'user'`, email).Scan(&uid)
	resp := map[string]any{
		"sent":    true,
		"message": "If an account exists for this email, a password reset link/token has been dispatched.",
	}
	if err == nil {
		rawToken := security.GenerateRandomToken(24)
		_, _ = s.database.Exec(r.Context(), `
			INSERT INTO auth_tokens (user_id, token_type, token_hash, expires_at)
			VALUES ($1, 'password_reset', $2, NOW() + INTERVAL '1 hour')`,
			uid, security.Sha256Hex(rawToken),
		)
		if s.notifier != nil {
			resetLink := ""
			if s.appURL != "" {
				resetLink = fmt.Sprintf(" Link: %s/reset-password?token=%s", strings.TrimRight(s.appURL, "/"), rawToken)
			}
			_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
				UserID:   uid,
				Email:    email,
				Category: "password_reset",
				Title:    "Reset Your PaySplit Password",
				Message:  fmt.Sprintf("Use this password reset token within 1 hour: %s.%s", rawToken, resetLink),
			})
		}
		if s.appEnv != "production" {
			resp["resetTokenPreview"] = rawToken
			resp["sandboxResetToken"] = rawToken
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

type resetPasswordRequest struct {
	Email           string `json:"email"`
	Token           string `json:"token"`
	ResetToken      string `json:"resetToken"`
	NewPassword     string `json:"newPassword"`
	ConfirmPassword string `json:"confirmPassword"`
}

func (s *Server) resetPassword(w http.ResponseWriter, r *http.Request) {
	var input resetPasswordRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	rawToken := strings.TrimSpace(input.ResetToken)
	if rawToken == "" {
		rawToken = strings.TrimSpace(input.Token)
	}
	if len(rawToken) < 10 || len(input.NewPassword) < 8 || len(input.NewPassword) > 128 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Valid reset token and new password (8+ chars) are required"})
		return
	}
	if input.ConfirmPassword != "" && input.NewPassword != input.ConfirmPassword {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Passwords do not match"})
		return
	}
	hash := security.Sha256Hex(rawToken)
	emailFilter := strings.ToLower(strings.TrimSpace(input.Email))
	var tokenID, uid string
	err := s.database.QueryRow(r.Context(), `
		SELECT at.id::text, at.user_id::text
		FROM auth_tokens at
		JOIN users u ON u.id = at.user_id
		WHERE at.token_type = 'password_reset'
		  AND at.token_hash = $1
		  AND at.used_at IS NULL
		  AND at.expires_at > NOW()
		  AND ($2 = '' OR LOWER(u.email) = LOWER($2))
		LIMIT 1`,
		hash, emailFilter,
	).Scan(&tokenID, &uid)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid or expired password reset token"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to reset password"})
		return
	}

	newHash, err := security.HashPassword(input.NewPassword)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	_, _ = s.database.Exec(r.Context(), `UPDATE auth_tokens SET used_at = NOW() WHERE id = $1`, tokenID)
	_, _ = s.database.Exec(r.Context(), `UPDATE users SET password_hash = $1, token_version = token_version + 1, updated_at = NOW() WHERE id = $2`, newHash, uid)
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', 'password_reset_completed', 'user', $2, '{}'::jsonb)`, uid, uid)

	var email string
	if s.database.QueryRow(r.Context(), `SELECT email FROM users WHERE id = $1`, uid).Scan(&email) == nil && s.notifier != nil {
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   uid,
			Email:    email,
			Category: "password_changed",
			Title:    "Your PaySplit Password Was Reset",
			Message:  "Your account password was changed and previous sessions were invalidated.",
		})
	}
	writeJSON(w, http.StatusOK, map[string]bool{"reset": true})
}

var _ = json.Marshal
