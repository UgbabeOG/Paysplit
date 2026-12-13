package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
)

var walletCategories = map[string]struct{}{
	"Savings": {}, "Emergency": {}, "Rent": {}, "Bills": {},
	"Education": {}, "Travel": {}, "Investment": {}, "Other": {},
}

type walletResponse struct {
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	Category         string    `json:"category"`
	Description      string    `json:"description"`
	AccentColor      string    `json:"accentColor"`
	TargetKobo       int64     `json:"targetKobo"`
	BalanceKobo      int64     `json:"balanceKobo"`
	Status           string    `json:"status"`
	LinkedRuleID     *string   `json:"linkedRuleId"`
	LinkedRulesCount int       `json:"linkedRulesCount"`
	CreatedAt        time.Time `json:"createdAt"`
}

func normalizeAccentColor(c string) string {
	switch strings.ToLower(strings.TrimSpace(c)) {
	case "green", "coral", "purple", "blue":
		return strings.ToLower(strings.TrimSpace(c))
	default:
		return "green"
	}
}

func (s *Server) listWallets(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	recon, err := ledger.ReconcileUserBalances(r.Context(), s.database, uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to reconcile wallet balances"})
		return
	}
	rows, err := s.database.Query(r.Context(), `
		SELECT sw.id::text, sw.name, sw.category, COALESCE(sw.description, ''), COALESCE(sw.accent_color, 'green'),
		       sw.target_kobo, sw.balance_kobo, sw.status, sw.created_at,
		       (SELECT ar.id::text FROM allocation_rules ar WHERE ar.savings_wallet_id = sw.id AND ar.user_id = sw.user_id LIMIT 1)
		FROM savings_wallets sw
		WHERE sw.user_id = $1
		ORDER BY sw.created_at ASC`,
		uid,
	)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load wallets"})
		return
	}
	defer rows.Close()

	wallets := make([]walletResponse, 0)
	var totalBalance int64
	for rows.Next() {
		var wlt walletResponse
		var linkedRule pgtype.Text
		if err := rows.Scan(
			&wlt.ID, &wlt.Name, &wlt.Category, &wlt.Description, &wlt.AccentColor,
			&wlt.TargetKobo, &wlt.BalanceKobo, &wlt.Status, &wlt.CreatedAt, &linkedRule,
		); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load wallets"})
			return
		}
		wlt.AccentColor = normalizeAccentColor(wlt.AccentColor)
		if linkedRule.Valid {
			v := linkedRule.String
			wlt.LinkedRuleID = &v
			wlt.LinkedRulesCount = 1
		}
		totalBalance += wlt.BalanceKobo
		wallets = append(wallets, wlt)
	}
	totalSavings := recon.SavingsKobo
	if len(wallets) == 1 {
		wallets[0].BalanceKobo = totalSavings
	} else if totalBalance > 0 {
		totalSavings = totalBalance
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"wallets":               wallets,
		"totalBalanceKobo":      totalBalance,
		"totalSavingsKobo":      totalSavings,
		"collectionBalanceKobo": recon.CollectionKobo,
	})
}

func (s *Server) getWallet(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet ID"})
		return
	}
	uid := requestUserID(r)
	var wlt walletResponse
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, name, category, COALESCE(description, ''), COALESCE(accent_color, 'green'),
		       target_kobo, balance_kobo, status, created_at
		FROM savings_wallets WHERE id = $1 AND user_id = $2`,
		id, uid,
	).Scan(
		&wlt.ID, &wlt.Name, &wlt.Category, &wlt.Description, &wlt.AccentColor,
		&wlt.TargetKobo, &wlt.BalanceKobo, &wlt.Status, &wlt.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Wallet not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load wallet"})
		return
	}
	wlt.AccentColor = normalizeAccentColor(wlt.AccentColor)

	var walletCount int
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM savings_wallets WHERE user_id = $1`, uid).Scan(&walletCount)
	availableBalanceKobo := wlt.BalanceKobo
	if walletCount == 1 {
		if recon, rErr := ledger.ReconcileUserBalances(r.Context(), s.database, uid); rErr == nil {
			availableBalanceKobo = recon.SavingsKobo
			wlt.BalanceKobo = recon.SavingsKobo
		}
	}

	var contributed, withdrawn, pendingKobo int64
	var depositCount, withdrawalCount int
	_ = s.database.QueryRow(r.Context(), `
		SELECT
			COALESCE(SUM(amount_kobo) FILTER (WHERE tx_type = 'savings_transfer' AND status = 'successful'), 0)::bigint,
			COALESCE(SUM(amount_kobo) FILTER (WHERE tx_type = 'wallet_withdrawal' AND status = 'successful'), 0)::bigint,
			COALESCE(SUM(amount_kobo) FILTER (WHERE status IN ('pending', 'processing')), 0)::bigint,
			COUNT(*) FILTER (WHERE tx_type = 'savings_transfer')::int,
			COUNT(*) FILTER (WHERE tx_type = 'wallet_withdrawal')::int
		FROM payment_transactions WHERE savings_wallet_id = $1 AND user_id = $2`,
		id, uid,
	).Scan(&contributed, &withdrawn, &pendingKobo, &depositCount, &withdrawalCount)

	var destAcct any
	var caNum, caBank, caName string
	if s.database.QueryRow(r.Context(), `
		SELECT account_number, bank_name, account_name
		FROM collection_accounts WHERE user_id = $1 AND status = 'active' LIMIT 1`, uid).
		Scan(&caNum, &caBank, &caName) == nil {
		destAcct = map[string]any{
			"accountNumber": caNum,
			"bankName":      caBank,
			"accountName":   caName,
		}
	}

	rules, _ := s.loadRules(r.Context(), uid)
	var linkedRule *allocationRuleResponse
	for i := range rules {
		if rules[i].SavingsWalletID != nil && *rules[i].SavingsWalletID == id {
			linkedRule = &rules[i]
			wlt.LinkedRuleID = &rules[i].ID
			wlt.LinkedRulesCount = 1
			break
		}
	}

	txs, _, _ := s.queryTransactions(r.Context(), uid, txFilter{WalletID: id, Limit: 50})

	writeJSON(w, http.StatusOK, map[string]any{
		"wallet": wlt,
		"stats": map[string]any{
			"availableBalanceKobo": availableBalanceKobo,
			"totalAllocatedKobo":   contributed,
			"totalMovedBackKobo":   withdrawn,
			"pendingKobo":          pendingKobo,
			"totalContributedKobo": contributed,
			"totalWithdrawnKobo":   withdrawn,
			"depositCount":         depositCount,
			"withdrawalCount":      withdrawalCount,
		},
		"destinationCollectionAccount": destAcct,
		"linkedRule":                   linkedRule,
		"transactions":                 txs,
	})
}

type walletMutationRequest struct {
	Name        *string `json:"name"`
	Category    *string `json:"category"`
	Description *string `json:"description"`
	AccentColor *string `json:"accentColor"`
	TargetKobo  *int64  `json:"targetKobo"`
	Status      *string `json:"status"`
}

func (s *Server) createWallet(w http.ResponseWriter, r *http.Request) {
	var input walletMutationRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	name := ""
	if input.Name != nil {
		name = strings.TrimSpace(*input.Name)
	}
	category := "Savings"
	if input.Category != nil && strings.TrimSpace(*input.Category) != "" {
		category = strings.TrimSpace(*input.Category)
	}
	if _, ok := walletCategories[category]; !ok {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet category"})
		return
	}
	if len(name) < 2 || len(name) > 100 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Wallet name must contain 2 to 100 characters"})
		return
	}
	var targetKobo int64
	if input.TargetKobo != nil {
		if *input.TargetKobo < 0 || *input.TargetKobo > 1_000_000_000_000 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid target amount"})
			return
		}
		targetKobo = *input.TargetKobo
	}
	desc := ""
	if input.Description != nil {
		desc = strings.TrimSpace(*input.Description)
	}
	accent := "green"
	if input.AccentColor != nil && strings.TrimSpace(*input.AccentColor) != "" {
		accent = normalizeAccentColor(*input.AccentColor)
	}

	var wlt walletResponse
	err := s.database.QueryRow(r.Context(), `
		INSERT INTO savings_wallets (user_id, name, category, description, accent_color, target_kobo, balance_kobo, status)
		VALUES ($1, $2, $3, $4, $5, $6, 0, 'active')
		RETURNING id::text, name, category, description, accent_color, target_kobo, balance_kobo, status, created_at`,
		requestUserID(r), name, category, desc, accent, targetKobo,
	).Scan(&wlt.ID, &wlt.Name, &wlt.Category, &wlt.Description, &wlt.AccentColor, &wlt.TargetKobo, &wlt.BalanceKobo, &wlt.Status, &wlt.CreatedAt)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to create wallet"})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"wallet": wlt})
}

func (s *Server) updateWallet(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet ID"})
		return
	}
	var input walletMutationRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.Category != nil {
		c := strings.TrimSpace(*input.Category)
		if _, ok := walletCategories[c]; !ok {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet category"})
			return
		}
		input.Category = &c
	}
	if input.Status != nil && *input.Status != "active" && *input.Status != "paused" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Wallet status must be active or paused"})
		return
	}
	if input.TargetKobo != nil && (*input.TargetKobo < 0 || *input.TargetKobo > 1_000_000_000_000) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid target amount"})
		return
	}

	if input.AccentColor != nil {
		norm := normalizeAccentColor(*input.AccentColor)
		input.AccentColor = &norm
	}
	var wlt walletResponse
	err := s.database.QueryRow(r.Context(), `
		UPDATE savings_wallets
		SET name = COALESCE($1, name),
		    category = COALESCE($2, category),
		    description = COALESCE($3, description),
		    accent_color = COALESCE($4, accent_color),
		    target_kobo = COALESCE($5, target_kobo),
		    status = COALESCE($6, status),
		    updated_at = NOW()
		WHERE id = $7 AND user_id = $8
		RETURNING id::text, name, category, COALESCE(description, ''), COALESCE(accent_color, 'green'), target_kobo, balance_kobo, status, created_at`,
		trimmed(input.Name), input.Category, trimmed(input.Description), input.AccentColor, input.TargetKobo, input.Status,
		id, requestUserID(r),
	).Scan(&wlt.ID, &wlt.Name, &wlt.Category, &wlt.Description, &wlt.AccentColor, &wlt.TargetKobo, &wlt.BalanceKobo, &wlt.Status, &wlt.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Wallet not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update wallet"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"wallet": wlt})
}

func (s *Server) deleteWallet(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet ID"})
		return
	}
	uid := requestUserID(r)
	tx, err := s.database.Begin(r.Context())
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete wallet"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var balanceKobo int64
	err = tx.QueryRow(r.Context(), `SELECT balance_kobo FROM savings_wallets WHERE id = $1 AND user_id = $2 FOR UPDATE`, id, uid).Scan(&balanceKobo)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Wallet not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete wallet"})
		return
	}
	if balanceKobo > 0 {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":       "Withdraw all wallet funds to your salary collection account before deleting this wallet.",
			"code":        "WALLET_HAS_BALANCE",
			"balanceKobo": balanceKobo,
		})
		return
	}

	var linkedRules int
	_ = tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM allocation_rules WHERE savings_wallet_id = $1 AND user_id = $2`, id, uid).Scan(&linkedRules)
	if linkedRules > 0 && r.URL.Query().Get("force") != "true" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":            "This wallet has a linked split rule. Confirm deletion to permanently remove the wallet and its rule.",
			"code":             "DESTINATION_IN_USE",
			"linkedRulesCount": linkedRules,
		})
		return
	}

	_, _ = tx.Exec(r.Context(), `DELETE FROM savings_wallets WHERE id = $1 AND user_id = $2`, id, uid)
	if err := tx.Commit(r.Context()); err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete wallet"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

type walletWithdrawRequest struct {
	AmountKobo     int64  `json:"amountKobo"`
	IdempotencyKey string `json:"idempotencyKey"`
}

func (s *Server) previewWalletWithdraw(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet ID"})
		return
	}
	var amountKobo int64
	if r.Method == http.MethodGet {
		parsed, err := strconv.ParseInt(strings.TrimSpace(r.URL.Query().Get("amountKobo")), 10, 64)
		if err != nil || parsed <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "amountKobo query parameter must be a positive integer"})
			return
		}
		amountKobo = parsed
	} else {
		var input walletWithdrawRequest
		if !decodeRequest(w, r, &input) {
			return
		}
		if input.AmountKobo <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "amountKobo must be a positive integer"})
			return
		}
		amountKobo = input.AmountKobo
	}

	uid := requestUserID(r)
	var name string
	var bal int64
	if err := s.database.QueryRow(r.Context(), `SELECT name, balance_kobo FROM savings_wallets WHERE id = $1 AND user_id = $2`, id, uid).
		Scan(&name, &bal); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Wallet not found"})
		return
	}
	var walletCount int
	_ = s.database.QueryRow(r.Context(), `SELECT COUNT(*)::int FROM savings_wallets WHERE user_id = $1`, uid).Scan(&walletCount)
	if walletCount == 1 {
		if recon, rErr := ledger.ReconcileUserBalances(r.Context(), s.database, uid); rErr == nil {
			bal = recon.SavingsKobo
		}
	}
	if amountKobo > bal {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error":                "Insufficient wallet balance for withdrawal preview.",
			"code":                 "INSUFFICIENT_WALLET_BALANCE",
			"availableBalanceKobo": bal,
		})
		return
	}

	destLabel := "Salary Collection Account"
	var caBank, caNum string
	if s.database.QueryRow(r.Context(), `
		SELECT bank_name, account_number FROM collection_accounts WHERE user_id = $1 AND status = 'active' LIMIT 1`, uid).
		Scan(&caBank, &caNum) == nil {
		destLabel = caBank + " (" + caNum + ")"
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"sourceWallet": map[string]any{
			"id":                   id,
			"name":                 name,
			"availableBalanceKobo": bal,
		},
		"destinationAccount":         destLabel,
		"amountKobo":                 amountKobo,
		"feeKobo":                    0,
		"netAmountKobo":              amountKobo,
		"remainingWalletBalanceKobo": bal - amountKobo,
		"walletId":                   id,
		"walletName":                 name,
		"availableKobo":              bal,
		"requestedAmountKobo":        amountKobo,
		"sufficient":                 true,
	})
}

func (s *Server) withdrawWallet(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid wallet ID"})
		return
	}
	var input walletWithdrawRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if s.splits == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
		return
	}
	idemp := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemp == "" {
		idemp = strings.TrimSpace(input.IdempotencyKey)
	}
	res, err := s.splits.WithdrawFromWalletToCollection(r.Context(), requestUserID(r), id, input.AmountKobo, idemp)
	if err != nil {
		s.writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) getLegacySavings(w http.ResponseWriter, r *http.Request) {
	var wlt walletResponse
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, name, category, target_kobo, balance_kobo, status, created_at
		FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`,
		requestUserID(r),
	).Scan(&wlt.ID, &wlt.Name, &wlt.Category, &wlt.TargetKobo, &wlt.BalanceKobo, &wlt.Status, &wlt.CreatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusOK, map[string]any{"wallet": nil})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load savings wallet"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"wallet": wlt})
}

func (s *Server) updateLegacySavingsTarget(w http.ResponseWriter, r *http.Request) {
	var input struct {
		TargetKobo int64 `json:"targetKobo"`
	}
	if !decodeRequest(w, r, &input) {
		return
	}
	var id string
	if err := s.database.QueryRow(r.Context(), `
		SELECT id::text FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`, requestUserID(r)).
		Scan(&id); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Savings wallet not found"})
		return
	}
	_, _ = s.database.Exec(r.Context(), `UPDATE savings_wallets SET target_kobo = $1, updated_at = NOW() WHERE id = $2`, input.TargetKobo, id)
	writeJSON(w, http.StatusOK, map[string]any{"updated": true, "targetKobo": input.TargetKobo})
}

func (s *Server) withdrawLegacySavings(w http.ResponseWriter, r *http.Request) {
	var input walletWithdrawRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	var id string
	if err := s.database.QueryRow(r.Context(), `
		SELECT id::text FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`, requestUserID(r)).
		Scan(&id); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Savings wallet not found"})
		return
	}
	if s.splits == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
		return
	}
	idemp := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if idemp == "" {
		idemp = strings.TrimSpace(input.IdempotencyKey)
	}
	res, err := s.splits.WithdrawFromWalletToCollection(r.Context(), requestUserID(r), id, input.AmountKobo, idemp)
	if err != nil {
		s.writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) updateLegacySavings(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name       *string `json:"name"`
		TargetKobo *int64  `json:"targetKobo"`
		Status     *string `json:"status"`
	}
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.TargetKobo != nil && (*input.TargetKobo < 0 || *input.TargetKobo > 1_000_000_000_000) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid target amount"})
		return
	}
	if input.Status != nil && *input.Status != "active" && *input.Status != "paused" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Status must be active or paused"})
		return
	}
	var id string
	if err := s.database.QueryRow(r.Context(), `
		SELECT id::text FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1`, requestUserID(r)).
		Scan(&id); err != nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Savings wallet not found"})
		return
	}
	var wlt walletResponse
	err := s.database.QueryRow(r.Context(), `
		UPDATE savings_wallets
		SET name = COALESCE($1, name),
		    target_kobo = COALESCE($2, target_kobo),
		    status = COALESCE($3, status),
		    updated_at = NOW()
		WHERE id = $4
		RETURNING id::text, name, category, COALESCE(description, ''), COALESCE(accent_color, 'green'), target_kobo, balance_kobo, status, created_at`,
		trimmed(input.Name), input.TargetKobo, input.Status, id,
	).Scan(&wlt.ID, &wlt.Name, &wlt.Category, &wlt.Description, &wlt.AccentColor, &wlt.TargetKobo, &wlt.BalanceKobo, &wlt.Status, &wlt.CreatedAt)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update savings wallet"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"wallet": wlt})
}

func (s *Server) listLegacySavingsTransactions(w http.ResponseWriter, r *http.Request) {
	txs, total, err := s.queryTransactions(r.Context(), requestUserID(r), txFilter{Scope: "wallets", Limit: 50})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load savings transactions"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"transactions": txs, "total": total})
}

func (s *Server) writeDomainError(w http.ResponseWriter, err error) {
	var kycErr *splits.KYCBlockedError
	if errors.As(err, &kycErr) {
		writeJSON(w, http.StatusForbidden, map[string]any{
			"error":     kycErr.Message,
			"code":      "KYC_NOT_VERIFIED",
			"kycStatus": kycErr.KYCStatus,
		})
		return
	}
	var confErr *splits.ConflictError
	if errors.As(err, &confErr) {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": confErr.Message,
			"code":  confErr.Code,
		})
		return
	}
	var valErr *splits.ValidationError
	if errors.As(err, &valErr) {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error":   valErr.Message,
			"details": valErr.Details,
		})
		return
	}
	s.logger.Error("domain_action_failed", "error", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "An internal server error occurred"})
}
