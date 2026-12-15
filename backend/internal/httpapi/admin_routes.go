package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
)

type adminContextKey struct{}

type adminSessionUser struct {
	ID           string
	Email        string
	ManagedByEnv bool
}

func (s *Server) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.sessionSecret == "" {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Admin session signing is not configured"})
			return
		}
		header := r.Header.Get("Authorization")
		if !strings.HasPrefix(header, "Bearer ") {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Admin authentication required"})
			return
		}
		token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
		claims, err := security.VerifyJWT(token, s.sessionSecret)
		if err != nil || claims.Role != "admin" {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Valid admin session required"})
			return
		}

		if claims.Subject == "env-admin" && s.adminPasscode != "" {
			ctx := context.WithValue(r.Context(), adminContextKey{}, adminSessionUser{
				ID:           "env-admin",
				Email:        fallbackStr(claims.Email, "admin@paysplit.local"),
				ManagedByEnv: true,
			})
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}

		var email string
		var dbVersion int
		err = s.database.QueryRow(r.Context(), `
			SELECT email, token_version FROM admin_accounts WHERE id = $1`, claims.Subject).
			Scan(&email, &dbVersion)
		if errors.Is(err, pgx.ErrNoRows) || err != nil || dbVersion != claims.TokenVersion {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Admin session has expired or been revoked"})
			return
		}

		ctx := context.WithValue(r.Context(), adminContextKey{}, adminSessionUser{ID: claims.Subject, Email: email})
		next.ServeHTTP(w, r.WithContext(ctx))
	}
}

func currentAdmin(r *http.Request) adminSessionUser {
	u, _ := r.Context().Value(adminContextKey{}).(adminSessionUser)
	return u
}

func (s *Server) adminStatus(w http.ResponseWriter, r *http.Request) {
	var count int
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM admin_accounts`).Scan(&count)
	passcodeConfigured := s.adminPasscode != ""
	bootstrapped := passcodeConfigured || count > 0
	writeJSON(w, http.StatusOK, map[string]any{
		"bootstrapped": bootstrapped,
		"configured":   bootstrapped,
	})
}

type adminBootstrapRequest struct {
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"displayName"`
	FirstName   string `json:"firstName"`
	LastName    string `json:"lastName"`
	Phone       string `json:"phone"`
	SetupSecret string `json:"setupSecret"`
}

func (s *Server) adminBootstrap(w http.ResponseWriter, r *http.Request) {
	if s.adminPasscode != "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Admin authentication is managed via ADMIN_PASSCODE."})
		return
	}
	var input adminBootstrapRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if s.appEnv == "production" || !s.devAdminBootstrap {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Admin bootstrap is disabled in this environment."})
		return
	}

	email := strings.ToLower(strings.TrimSpace(input.Email))
	if parsed, err := mail.ParseAddress(email); err != nil || !strings.EqualFold(parsed.Address, email) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Valid admin email is required"})
		return
	}
	if len(input.Password) < 10 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Admin password must be at least 10 characters."})
		return
	}
	hash, err := security.HashPassword(input.Password)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}

	first := strings.TrimSpace(input.FirstName)
	last := strings.TrimSpace(input.LastName)
	display := strings.TrimSpace(input.DisplayName)
	if display == "" {
		display = strings.TrimSpace(first + " " + last)
	}
	if display == "" {
		display = "PaySplit Admin"
	}

	tx, err := s.database.Begin(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to bootstrap admin account"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	_, _ = tx.Exec(r.Context(), `LOCK TABLE admin_accounts IN EXCLUSIVE MODE`)
	var count int
	_ = tx.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM admin_accounts`).Scan(&count)
	if count > 0 {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Admin portal is already initialized"})
		return
	}

	var id string
	var version int
	err = tx.QueryRow(r.Context(), `
		INSERT INTO admin_accounts (email, password_hash, display_name, first_name, last_name, phone)
		VALUES ($1, $2, $3, $4, $5, $6)
		RETURNING id::text, token_version`,
		email, hash, display, first, last, strings.TrimSpace(input.Phone),
	).Scan(&id, &version)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to bootstrap admin account"})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to bootstrap admin account"})
		return
	}

	token, _ := security.SignJWT(security.SessionClaims{
		Subject:      id,
		Email:        email,
		Role:         "admin",
		TokenVersion: version,
	}, s.sessionSecret, 12*time.Hour)

	writeJSON(w, http.StatusCreated, map[string]any{
		"token": token,
		"admin": map[string]any{
			"id": id, "email": email, "displayName": display, "firstName": first, "lastName": last,
		},
	})
}

type adminLoginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	Passcode string `json:"passcode"`
}

func (s *Server) adminLogin(w http.ResponseWriter, r *http.Request) {
	if s.sessionSecret == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Admin session signing is not configured"})
		return
	}
	var input adminLoginRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	secret := input.Passcode
	if secret == "" {
		secret = input.Password
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))

	if s.adminPasscode != "" {
		if secret == "" || !security.ConstantTimeEqual(secret, s.adminPasscode) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid admin passcode"})
			return
		}
		admEmail := fallbackStr(email, "admin@paysplit.local")
		token, _ := security.SignJWT(security.SessionClaims{
			Subject:      "env-admin",
			Email:        admEmail,
			Role:         "admin",
			TokenVersion: 1,
		}, s.sessionSecret, 12*time.Hour)
		writeJSON(w, http.StatusOK, map[string]any{
			"token": token,
			"admin": map[string]any{
				"id":           "env-admin",
				"email":        admEmail,
				"displayName":  "PaySplit Operations Admin",
				"firstName":    "Operations",
				"lastName":     "Admin",
				"managedByEnv": true,
			},
		})
		return
	}

	if email == "" || secret == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Admin email and passcode are required"})
		return
	}

	var id, hash, displayName, firstName, lastName, phone string
	var version int
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, password_hash, display_name, first_name, last_name, phone, token_version
		FROM admin_accounts WHERE LOWER(email) = LOWER($1)`, email).
		Scan(&id, &hash, &displayName, &firstName, &lastName, &phone, &version)
	if errors.Is(err, pgx.ErrNoRows) || !security.VerifyPassword(secret, hash) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid admin credentials"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to sign in"})
		return
	}
	token, _ := security.SignJWT(security.SessionClaims{
		Subject:      id,
		Email:        email,
		Role:         "admin",
		TokenVersion: version,
	}, s.sessionSecret, 12*time.Hour)
	writeJSON(w, http.StatusOK, map[string]any{
		"token": token,
		"admin": map[string]any{
			"id": id, "email": email, "displayName": displayName,
			"firstName": firstName, "lastName": lastName, "phone": phone,
		},
	})
}

func (s *Server) adminLogout(w http.ResponseWriter, r *http.Request) {
	adm := currentAdmin(r)
	if !adm.ManagedByEnv && validUUID(adm.ID) {
		_, _ = s.database.Exec(r.Context(), `UPDATE admin_accounts SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1`, adm.ID)
	}
	writeJSON(w, http.StatusOK, map[string]bool{"loggedOut": true})
}

func (s *Server) adminForgotPassword(w http.ResponseWriter, r *http.Request) {
	var input forgotPasswordRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	email := strings.ToLower(strings.TrimSpace(input.Email))
	var id string
	resp := map[string]any{
		"sent":    true,
		"message": "If an admin account exists, reset instructions have been prepared.",
	}
	if s.database.QueryRow(r.Context(), `SELECT id::text FROM admin_accounts WHERE LOWER(email) = LOWER($1)`, email).Scan(&id) == nil {
		rawToken := security.GenerateRandomToken(24)
		_, _ = s.database.Exec(r.Context(), `
			UPDATE admin_accounts
			SET password_reset_token_hash = $1, password_reset_expires_at = NOW() + INTERVAL '1 hour'
			WHERE id = $2`,
			security.Sha256Hex(rawToken), id,
		)
		if s.appEnv != "production" {
			resp["resetTokenPreview"] = rawToken
			resp["sandboxResetToken"] = rawToken
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) adminResetPassword(w http.ResponseWriter, r *http.Request) {
	var input resetPasswordRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	rawToken := strings.TrimSpace(input.ResetToken)
	if rawToken == "" {
		rawToken = strings.TrimSpace(input.Token)
	}
	if len(rawToken) < 10 || len(input.NewPassword) < 10 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Valid reset token and new password (10+ chars) are required"})
		return
	}
	emailFilter := strings.ToLower(strings.TrimSpace(input.Email))
	var id string
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text FROM admin_accounts
		WHERE password_reset_token_hash = $1
		  AND password_reset_expires_at > NOW()
		  AND ($2 = '' OR LOWER(email) = LOWER($2))`,
		security.Sha256Hex(rawToken), emailFilter,
	).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid or expired reset token"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to reset admin password"})
		return
	}
	hash, err := security.HashPassword(input.NewPassword)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	_, _ = s.database.Exec(r.Context(), `
		UPDATE admin_accounts
		SET password_hash = $1, token_version = token_version + 1,
		    password_reset_token_hash = '', password_reset_expires_at = NULL, updated_at = NOW()
		WHERE id = $2`, hash, id)
	writeJSON(w, http.StatusOK, map[string]bool{"reset": true})
}

func (s *Server) adminProfile(w http.ResponseWriter, r *http.Request) {
	adm := currentAdmin(r)
	if adm.ManagedByEnv {
		writeJSON(w, http.StatusOK, map[string]any{
			"admin": map[string]any{
				"id":           "env-admin",
				"email":        adm.Email,
				"displayName":  "PaySplit Operations Admin",
				"firstName":    "Operations",
				"lastName":     "Admin",
				"phone":        "",
				"managedByEnv": true,
			},
		})
		return
	}
	var email, displayName, firstName, lastName, phone string
	var createdAt time.Time
	if err := s.database.QueryRow(r.Context(), `
		SELECT email, display_name, first_name, last_name, phone, created_at FROM admin_accounts WHERE id = $1`, adm.ID).
		Scan(&email, &displayName, &firstName, &lastName, &phone, &createdAt); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Admin account not found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"admin": map[string]any{
			"id": adm.ID, "email": email, "displayName": displayName,
			"firstName": firstName, "lastName": lastName, "phone": phone, "createdAt": createdAt,
		},
	})
}

type adminUpdateProfileRequest struct {
	FirstName       *string `json:"firstName"`
	LastName        *string `json:"lastName"`
	Phone           *string `json:"phone"`
	CurrentPassword string  `json:"currentPassword"`
	NewPassword     string  `json:"newPassword"`
	ConfirmPassword string  `json:"confirmPassword"`
}

func (s *Server) updateAdminProfile(w http.ResponseWriter, r *http.Request) {
	adm := currentAdmin(r)
	if adm.ManagedByEnv {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Env-managed admin accounts cannot be modified via profile settings."})
		return
	}
	var input adminUpdateProfileRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.NewPassword != "" {
		if input.ConfirmPassword != "" && input.NewPassword != input.ConfirmPassword {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "New passwords do not match"})
			return
		}
		var storedHash string
		if err := s.database.QueryRow(r.Context(), `SELECT password_hash FROM admin_accounts WHERE id = $1`, adm.ID).Scan(&storedHash); err != nil {
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "Admin not found"})
			return
		}
		if !security.VerifyPassword(input.CurrentPassword, storedHash) {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Current password is incorrect"})
			return
		}
		hash, err := security.HashPassword(input.NewPassword)
		if err != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
			return
		}
		_, _ = s.database.Exec(r.Context(), `UPDATE admin_accounts SET password_hash = $1, token_version = token_version + 1 WHERE id = $2`, hash, adm.ID)
	}
	_, _ = s.database.Exec(r.Context(), `
		UPDATE admin_accounts
		SET first_name = COALESCE($1, first_name),
		    last_name = COALESCE($2, last_name),
		    display_name = COALESCE(NULLIF(TRIM(COALESCE($1, first_name) || ' ' || COALESCE($2, last_name)), ''), display_name),
		    phone = COALESCE($3, phone),
		    updated_at = NOW()
		WHERE id = $4`,
		trimmed(input.FirstName), trimmed(input.LastName), trimmed(input.Phone), adm.ID,
	)
	s.adminProfile(w, r)
}

func (s *Server) loadAdminOverview(ctx context.Context) map[string]any {
	var totalUsers, verifiedUsers, unverifiedUsers, pendingReviewUsers, totalCycles int
	var totalSalaryPaid int64
	_ = s.database.QueryRow(ctx, `
		SELECT
			COUNT(*)::int,
			COUNT(*) FILTER (WHERE k.status = 'verified')::int,
			COUNT(*) FILTER (WHERE COALESCE(k.status, 'unverified') <> 'verified')::int,
			COUNT(*) FILTER (WHERE COALESCE(k.status, '') IN ('pending', 'requires_review'))::int
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.role = 'user'`).
		Scan(&totalUsers, &verifiedUsers, &unverifiedUsers, &pendingReviewUsers)

	_ = s.database.QueryRow(ctx, `SELECT COALESCE(SUM(gross_amount_kobo), 0)::bigint, COUNT(*)::int FROM salary_cycles`).
		Scan(&totalSalaryPaid, &totalCycles)

	recentUsers := make([]map[string]any, 0)
	if uRows, uErr := s.database.Query(ctx, `
		SELECT u.id::text, u.email, u.first_name, u.last_name, COALESCE(k.status, 'unverified'), u.created_at
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.role = 'user'
		ORDER BY u.created_at DESC LIMIT 8`); uErr == nil {
		defer uRows.Close()
		for uRows.Next() {
			var uid, uemail, ufirst, ulast, ukyc string
			var ucreated time.Time
			if uRows.Scan(&uid, &uemail, &ufirst, &ulast, &ukyc, &ucreated) == nil {
				recentUsers = append(recentUsers, map[string]any{
					"id": uid, "email": uemail, "firstName": ufirst, "lastName": ulast,
					"kycStatus": ukyc, "createdAt": ucreated,
				})
			}
		}
	}

	recentSalaryPayments := make([]map[string]any, 0)
	if cRows, cErr := s.database.Query(ctx, `
		SELECT sc.id::text, sc.user_id::text, TRIM(u.first_name || ' ' || u.last_name), u.email,
		       sc.provider_reference, sc.gross_amount_kobo, sc.status, sc.received_at
		FROM salary_cycles sc
		JOIN users u ON u.id = sc.user_id
		ORDER BY sc.received_at DESC LIMIT 8`); cErr == nil {
		defer cRows.Close()
		for cRows.Next() {
			var scID, scUID, scUName, scUEmail, scRef, scStatus string
			var scGross int64
			var scRec time.Time
			if cRows.Scan(&scID, &scUID, &scUName, &scUEmail, &scRef, &scGross, &scStatus, &scRec) == nil {
				recentSalaryPayments = append(recentSalaryPayments, map[string]any{
					"id": scID, "userId": scUID, "userName": fallbackStr(scUName, scUEmail),
					"userEmail": scUEmail, "providerReference": scRef,
					"grossAmountKobo": scGross, "status": scStatus, "receivedAt": scRec,
				})
			}
		}
	}

	return map[string]any{
		"totalUsers":           totalUsers,
		"verifiedUsers":        verifiedUsers,
		"unverifiedUsers":      unverifiedUsers,
		"pendingReviewUsers":   pendingReviewUsers,
		"totalSalaryPaidKobo":  totalSalaryPaid,
		"totalCycles":          totalCycles,
		"recentUsers":          recentUsers,
		"recentSalaryPayments": recentSalaryPayments,
	}
}

func (s *Server) adminOverview(w http.ResponseWriter, r *http.Request) {
	overview := s.loadAdminOverview(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"overview": overview,
		"metrics":  overview,
	})
}

func (s *Server) adminTransactions(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	userIDFilter := strings.TrimSpace(q.Get("userId"))
	if userIDFilter != "" && !validUUID(userIDFilter) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid userId filter"})
		return
	}
	statusFilter := strings.TrimSpace(q.Get("status"))
	txTypeFilter := strings.TrimSpace(q.Get("txType"))
	search := strings.TrimSpace(q.Get("q"))
	if search == "" {
		search = strings.TrimSpace(q.Get("search"))
	}
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	offset, _ := strconv.Atoi(q.Get("offset"))
	if offset < 0 {
		offset = 0
	}

	clauses := []string{"1=1"}
	args := make([]any, 0)
	argIdx := 1
	add := func(sqlExpr string, val any) {
		clauses = append(clauses, fmt.Sprintf(sqlExpr, argIdx))
		args = append(args, val)
		argIdx++
	}
	if userIDFilter != "" {
		add("pt.user_id = $%d::uuid", userIDFilter)
	}
	if statusFilter != "" {
		add("pt.status = $%d", statusFilter)
	}
	if txTypeFilter != "" {
		add("pt.tx_type = $%d", txTypeFilter)
	}
	if search != "" {
		add("(u.email ILIKE $%d OR pt.destination_label ILIKE $%d OR COALESCE(pt.provider_reference, '') ILIKE $%d)", "%"+search+"%")
	}
	whereSQL := strings.Join(clauses, " AND ")

	var total int
	_ = s.database.QueryRow(r.Context(), `
		SELECT COUNT(*)::int FROM payment_transactions pt JOIN users u ON u.id = pt.user_id WHERE `+whereSQL, args...,
	).Scan(&total)

	args = append(args, limit, offset)
	rows, err := s.database.Query(r.Context(), fmt.Sprintf(`
		SELECT pt.id::text, pt.user_id::text, TRIM(u.first_name || ' ' || u.last_name), u.email,
		       pt.tx_type, pt.destination_label, pt.amount_kobo, pt.status, pt.provider,
		       COALESCE(pt.provider_reference, ''), pt.created_at
		FROM payment_transactions pt
		JOIN users u ON u.id = pt.user_id
		WHERE %s
		ORDER BY pt.created_at DESC
		LIMIT $%d OFFSET $%d`, whereSQL, argIdx, argIdx+1), args...)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load admin transactions"})
		return
	}
	defer rows.Close()

	list := make([]map[string]any, 0)
	for rows.Next() {
		var id, uid, uname, email, txType, label, status, prov, ref string
		var amt int64
		var ts time.Time
		if rows.Scan(&id, &uid, &uname, &email, &txType, &label, &amt, &status, &prov, &ref, &ts) == nil {
			list = append(list, map[string]any{
				"id": id, "userId": uid, "userName": fallbackStr(uname, email), "userEmail": email,
				"txType": txType, "destinationLabel": label,
				"amountKobo": amt, "status": status, "provider": prov, "providerReference": ref, "createdAt": ts,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"total":        total,
		"limit":        limit,
		"offset":       offset,
		"transactions": list,
	})
}

func (s *Server) adminTestRuns(w http.ResponseWriter, r *http.Request) {
	rows, err := s.database.Query(r.Context(), `
		SELECT atr.id::text, atr.target_user_id::text, TRIM(u.first_name || ' ' || u.last_name), u.email,
		       atr.admin_email, COALESCE(sc.id::text, ''), atr.provider_reference, atr.amount_kobo,
		       COALESCE(NULLIF(atr.resulting_cycle_status, ''), sc.status, 'received'),
		       COALESCE(sc.allocated_amount_kobo, 0)::bigint,
		       COALESCE(sc.remaining_amount_kobo, atr.amount_kobo)::bigint,
		       atr.auto_split_triggered, atr.failure_reason, atr.created_at
		FROM admin_test_runs atr
		JOIN users u ON u.id = atr.target_user_id
		LEFT JOIN salary_cycles sc ON sc.user_id = atr.target_user_id AND sc.provider_reference = atr.provider_reference
		ORDER BY atr.created_at DESC LIMIT 50`)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load test runs"})
		return
	}
	defer rows.Close()
	runs := make([]map[string]any, 0)
	for rows.Next() {
		var id, uid, uname, uemail, adminEmail, scID, ref, cycleStat, reason string
		var amt, allocAmt, remAmt int64
		var auto bool
		var ts time.Time
		if rows.Scan(&id, &uid, &uname, &uemail, &adminEmail, &scID, &ref, &amt, &cycleStat, &allocAmt, &remAmt, &auto, &reason, &ts) == nil {
			runs = append(runs, map[string]any{
				"id":                   id,
				"userId":               uid,
				"targetUserName":       fallbackStr(uname, uemail),
				"targetUserEmail":      uemail,
				"userEmail":            uemail,
				"adminEmail":           adminEmail,
				"salaryCycleId":        scID,
				"reference":            ref,
				"providerReference":    ref,
				"amountKobo":           amt,
				"cycleStatus":          cycleStat,
				"resultingCycleStatus": cycleStat,
				"allocatedAmountKobo":  allocAmt,
				"remainingAmountKobo":  remAmt,
				"autoSplitTriggered":   auto,
				"failureReason":        reason,
				"createdAt":            ts,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"testRuns": runs})
}

func (s *Server) adminListUsers(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	search := strings.TrimSpace(q.Get("q"))
	if search == "" {
		search = strings.TrimSpace(q.Get("search"))
	}
	kycFilter := strings.TrimSpace(q.Get("kycStatus"))

	rows, err := s.database.Query(r.Context(), `
		SELECT u.id::text, u.email, u.first_name, u.last_name, u.country, u.email_verified,
		       COALESCE(k.status, 'unverified'),
		       ca.account_number, ca.bank_name,
		       (SELECT COUNT(*)::int FROM allocation_rules ar WHERE ar.user_id = u.id) AS rule_count,
		       (SELECT COUNT(*)::int FROM allocation_rules ar WHERE ar.user_id = u.id AND ar.is_active) AS active_rules,
		       (SELECT COUNT(*)::int FROM salary_cycles sc WHERE sc.user_id = u.id) AS cycle_count,
		       u.created_at
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		LEFT JOIN collection_accounts ca ON ca.user_id = u.id AND ca.status = 'active'
		WHERE u.role = 'user'
		  AND ($1 = '' OR u.email ILIKE $2 OR u.first_name ILIKE $2 OR u.last_name ILIKE $2)
		  AND ($3 = '' OR COALESCE(k.status, 'unverified') = $3)
		ORDER BY u.created_at DESC LIMIT 100`,
		search, "%"+search+"%", kycFilter,
	)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to list users"})
		return
	}
	defer rows.Close()
	users := make([]map[string]any, 0)
	for rows.Next() {
		var id, email, first, last, country, kycStatus string
		var emailVerified bool
		var caNum, caBank pgtype.Text
		var ruleCount, activeRules, cycleCount int
		var createdAt time.Time
		if rows.Scan(&id, &email, &first, &last, &country, &emailVerified, &kycStatus, &caNum, &caBank, &ruleCount, &activeRules, &cycleCount, &createdAt) == nil {
			hasDVA := caNum.Valid && caNum.String != ""
			eligible := emailVerified && kycStatus == "verified" && hasDVA
			blockReason := ""
			switch {
			case !emailVerified:
				blockReason = "Email not verified"
			case kycStatus != "verified":
				blockReason = "KYC status is " + kycStatus
			case !hasDVA:
				blockReason = "No active virtual salary collection account"
			}
			var caNumPtr, caBankPtr *string
			if caNum.Valid {
				v := caNum.String
				caNumPtr = &v
			}
			if caBank.Valid {
				v := caBank.String
				caBankPtr = &v
			}
			users = append(users, map[string]any{
				"id":                      id,
				"email":                   email,
				"firstName":               first,
				"lastName":                last,
				"country":                 country,
				"emailVerified":           emailVerified,
				"kycStatus":               kycStatus,
				"collectionAccountNumber": caNumPtr,
				"collectionBankName":      caBankPtr,
				"isEligibleForTestPayin":  eligible,
				"hasCollectionAcct":       hasDVA,
				"ruleCount":               ruleCount,
				"activeRulesCount":        activeRules,
				"cycleCount":              cycleCount,
				"eligibleForPayIn":        eligible,
				"payInBlockReason":        blockReason,
				"createdAt":               createdAt,
			})
		}
	}
	overview := s.loadAdminOverview(r.Context())
	writeJSON(w, http.StatusOK, map[string]any{
		"overview": overview,
		"users":    users,
	})
}

func (s *Server) adminGetUser(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid user ID"})
		return
	}
	var email, first, last, phone, country, kycStatus, kycRegion, ngIDType, provCode, ninMasked, bvnMasked, docType, docMasked, liveness, rejReason string
	var emailVerified bool
	var verifiedAt *time.Time
	var createdAt time.Time
	if err := s.database.QueryRow(r.Context(), `
		SELECT u.email, u.first_name, u.last_name, u.phone, u.country, u.email_verified, u.created_at,
		       COALESCE(k.status, 'unverified'), COALESCE(k.kyc_region, 'NG'), COALESCE(k.ng_id_type, 'both'),
		       COALESCE(k.provider_code, ''), COALESCE(k.nin_masked, ''), COALESCE(k.bvn_masked, ''),
		       COALESCE(k.document_type, ''), COALESCE(k.document_masked, ''),
		       COALESCE(k.liveness_status, 'not_started'), COALESCE(k.rejection_reason, ''), k.verified_at
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.id = $1`, id).
		Scan(&email, &first, &last, &phone, &country, &emailVerified, &createdAt,
			&kycStatus, &kycRegion, &ngIDType, &provCode, &ninMasked, &bvnMasked,
			&docType, &docMasked, &liveness, &rejReason, &verifiedAt); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}

	var ca map[string]any
	var caNum, caName, caBank, caStatus string
	if s.database.QueryRow(r.Context(), `
		SELECT account_number, account_name, bank_name, status
		FROM collection_accounts WHERE user_id = $1 AND status = 'active' LIMIT 1`, id).
		Scan(&caNum, &caName, &caBank, &caStatus) == nil {
		ca = map[string]any{
			"account_number": caNum,
			"account_name":   caName,
			"bank_name":      caBank,
			"status":         caStatus,
		}
	}

	var salProfile map[string]any
	var empName string
	var expSalary int64
	var payDay int
	var autoSplit bool
	if s.database.QueryRow(r.Context(), `
		SELECT employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled
		FROM salary_profiles WHERE user_id = $1`, id).
		Scan(&empName, &expSalary, &payDay, &autoSplit) == nil {
		salProfile = map[string]any{
			"employer_name":        empName,
			"expected_salary_kobo": expSalary,
			"pay_day_of_month":     payDay,
			"auto_split_enabled":   autoSplit,
		}
	}

	recon, _ := ledger.ReconcileUserBalances(r.Context(), s.database, id)

	wallets := make([]map[string]any, 0)
	if wRows, wErr := s.database.Query(r.Context(), `
		SELECT id::text, name, category, target_kobo, balance_kobo, status
		FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC`, id); wErr == nil {
		defer wRows.Close()
		for wRows.Next() {
			var wid, wname, wcat, wstat string
			var wtarg, wbal int64
			if wRows.Scan(&wid, &wname, &wcat, &wtarg, &wbal, &wstat) == nil {
				wallets = append(wallets, map[string]any{
					"id": wid, "name": wname, "category": wcat,
					"targetKobo": wtarg, "balanceKobo": wbal, "status": wstat,
				})
			}
		}
	}

	rules, _ := s.loadRules(r.Context(), id)
	cycles, _ := s.querySalaryCycles(r.Context(), id, 20)

	// Masked beneficiaries
	bRows, _ := s.database.Query(r.Context(), `
		SELECT id::text, name, category, bank_name, account_number, account_name, is_verified, is_active
		FROM beneficiaries WHERE user_id = $1`, id)
	maskedBens := make([]map[string]any, 0)
	if bRows != nil {
		defer bRows.Close()
		for bRows.Next() {
			var bid, bname, bcat, bbank, bacct, bacctName string
			var bver, bact bool
			if bRows.Scan(&bid, &bname, &bcat, &bbank, &bacct, &bacctName, &bver, &bact) == nil {
				maskedBens = append(maskedBens, map[string]any{
					"id": bid, "name": bname, "category": bcat, "bankName": bbank,
					"accountNumberMasked": security.MaskIdentity(bacct),
					"accountName":         bacctName,
					"isVerified":          bver, "isActive": bact,
				})
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"user": map[string]any{
			"id": id, "email": email, "firstName": first, "lastName": last,
			"phone": security.MaskIdentity(phone), "phoneMasked": security.MaskIdentity(phone),
			"country": country, "emailVerified": emailVerified, "createdAt": createdAt,
			"kycStatus": kycStatus, "kycRegion": kycRegion,
			"ninMasked": ninMasked, "bvnMasked": bvnMasked, "documentMasked": docMasked,
		},
		"kyc": map[string]any{
			"status":          kycStatus,
			"kycRegion":       kycRegion,
			"ngIdType":        ngIDType,
			"providerCode":    provCode,
			"ninMasked":       ninMasked,
			"bvnMasked":       bvnMasked,
			"documentType":    docType,
			"documentMasked":  docMasked,
			"livenessStatus":  liveness,
			"rejectionReason": rejReason,
			"verifiedAt":      verifiedAt,
		},
		"collectionAccount": ca,
		"salaryProfile":     salProfile,
		"reconciliation":    recon,
		"wallets":           wallets,
		"beneficiaries":     maskedBens,
		"rules":             rules,
		"cycles":            cycles,
	})
}

type adminUpdateKYCRequest struct {
	Status          string `json:"status"`
	Reason          string `json:"reason"`
	RejectionReason string `json:"rejectionReason"`
}

func (s *Server) adminUpdateUserKYC(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid user ID"})
		return
	}
	var input adminUpdateKYCRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	valid := map[string]bool{
		"verified": true, "rejected": true, "requires_review": true, "reverification_required": true, "pending": true,
	}
	if !valid[input.Status] {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Unsupported KYC target status"})
		return
	}
	reason := strings.TrimSpace(input.RejectionReason)
	if reason == "" {
		reason = strings.TrimSpace(input.Reason)
	}
	if (input.Status == "rejected" || input.Status == "reverification_required") && reason == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Provide a clear reason when rejecting or requesting KYC re-verification."})
		return
	}

	var userEmail string
	if err := s.database.QueryRow(r.Context(), `SELECT email FROM users WHERE id = $1`, id).Scan(&userEmail); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}

	_, err := s.database.Exec(r.Context(), `
		INSERT INTO kyc_records (user_id, status, rejection_reason, liveness_status, verified_at)
		VALUES (
			$1, $2, $3,
			CASE WHEN $2 = 'verified' THEN 'passed' ELSE 'not_started' END,
			CASE WHEN $2 = 'verified' THEN NOW() ELSE NULL END
		)
		ON CONFLICT (user_id) DO UPDATE SET
			status = EXCLUDED.status,
			rejection_reason = EXCLUDED.rejection_reason,
			liveness_status = CASE WHEN EXCLUDED.status = 'verified' THEN 'passed' ELSE kyc_records.liveness_status END,
			verified_at = CASE WHEN EXCLUDED.status = 'verified' THEN NOW() ELSE kyc_records.verified_at END,
			updated_at = NOW()`,
		id, input.Status, reason,
	)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update KYC record"})
		return
	}

	adm := currentAdmin(r)
	meta, _ := json.Marshal(map[string]string{"status": input.Status, "reason": reason})
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'admin', $2, 'admin_kyc_updated', 'kyc_record', $4, $3::jsonb)`,
		id, adm.Email, string(meta), id,
	)

	if input.Status == "verified" && s.splits != nil {
		_ = s.splits.EnqueueHeldSalaryCycles(r.Context(), id)
	}
	if s.notifier != nil {
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   id,
			Email:    userEmail,
			Category: "kyc_status_update",
			Title:    "KYC Status Updated: " + strings.ToUpper(input.Status),
			Message:  fallbackStr(reason, "Your identity verification status has been reviewed by compliance."),
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"updated": true, "status": input.Status})
}

type adminTestPayInRequest struct {
	AmountKobo       int64  `json:"amountKobo"`
	SenderName       string `json:"senderName"`
	SenderBank       string `json:"senderBank"`
	TriggerAutoSplit *bool  `json:"triggerAutoSplit"`
}

func (s *Server) adminTriggerTestPayIn(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid user ID"})
		return
	}
	if s.appEnv == "production" {
		writeJSON(w, http.StatusForbidden, map[string]string{"error": "Admin test pay-in is disabled in production", "code": "TEST_PAYIN_DISABLED"})
		return
	}
	if s.splits == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
		return
	}
	var input adminTestPayInRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.AmountKobo <= 0 || input.AmountKobo > 1_000_000_000_000 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Test pay-in amount must be a positive integer in kobo"})
		return
	}

	var kycStatus string
	var caID pgtype.Text
	err := s.database.QueryRow(r.Context(), `
		SELECT COALESCE(k.status, 'unverified'),
		       (SELECT ca.id::text FROM collection_accounts ca WHERE ca.user_id = u.id AND ca.status = 'active' LIMIT 1)
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.id = $1`, id).
		Scan(&kycStatus, &caID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User not found"})
		return
	}
	if kycStatus != "verified" {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":     fmt.Sprintf("Test pay-in blocked: target user KYC must be verified (current: %s).", kycStatus),
			"code":      "KYC_NOT_VERIFIED",
			"kycStatus": kycStatus,
		})
		return
	}
	if !caID.Valid || caID.String == "" {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "User has no active salary collection account provisioned yet"})
		return
	}

	ref := fmt.Sprintf("adm_payin_%s_%s", strings.ReplaceAll(id, "-", "")[:8], security.GenerateRandomToken(6))
	res, err := s.splits.RecordIncomingSalaryPayment(r.Context(), splits.IncomingSalaryInput{
		UserID:              id,
		CollectionAccountID: caID.String,
		ProviderReference:   ref,
		GrossAmountKobo:     input.AmountKobo,
		SenderName:          fallbackStr(input.SenderName, "PaySplit Sandbox Payroll"),
		SenderBank:          fallbackStr(input.SenderBank, "Wema Bank"),
		TriggerAutoSplit:    input.TriggerAutoSplit,
	})
	if err != nil {
		s.writeDomainError(w, err)
		return
	}

	adm := currentAdmin(r)
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO admin_test_runs (
			target_user_id, admin_email, amount_kobo, provider_reference,
			auto_split_triggered, resulting_cycle_status, failure_reason
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		id, adm.Email, input.AmountKobo, ref, res.AutoSplitExecuted, res.CycleStatus, res.ErrorMessage,
	)

	var allocatedKobo int64
	_ = s.database.QueryRow(r.Context(), `SELECT COALESCE(allocated_amount_kobo, 0)::bigint FROM salary_cycles WHERE id = $1`, res.SalaryCycleID).Scan(&allocatedKobo)

	meta, _ := json.Marshal(map[string]any{
		"providerReference": ref,
		"amountKobo":        input.AmountKobo,
		"salaryCycleId":     res.SalaryCycleID,
		"cycleStatus":       res.CycleStatus,
	})
	_, _ = s.database.Exec(r.Context(), `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'admin', $2, 'admin_test_salary_payin', 'salary_cycle', $3, $4::jsonb)`,
		id, adm.Email, res.SalaryCycleID, string(meta),
	)

	writeJSON(w, http.StatusOK, map[string]any{
		"triggered":           true,
		"reference":           ref,
		"providerReference":   ref,
		"salaryCycleId":       res.SalaryCycleID,
		"cycleStatus":         res.CycleStatus,
		"allocatedAmountKobo": allocatedKobo,
		"autoSplitExecuted":   res.AutoSplitExecuted,
	})
}
