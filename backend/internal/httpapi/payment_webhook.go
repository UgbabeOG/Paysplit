package httpapi

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
)

type paystackWebhookPayload struct {
	Event string `json:"event"`
	Data  struct {
		ID            any    `json:"id"`
		Reference     string `json:"reference"`
		Status        string `json:"status"`
		Amount        int64  `json:"amount"`
		Authorization struct {
			ReceiverAccountNumber string `json:"receiver_bank_account_number"`
		} `json:"authorization"`
	} `json:"data"`
}

func (s *Server) paystackWebhook(w http.ResponseWriter, r *http.Request) {
	if s.paystack == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Payment provider is not configured"})
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid webhook body"})
		return
	}
	signature := r.Header.Get("x-paystack-signature")
	if !s.paystack.VerifyWebhookSignature(raw, signature) {
		eventID := "invalid-" + sha256Hex(raw)
		_, _ = s.database.Exec(r.Context(), `
			INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status, error_message)
			VALUES ('paystack', $1, 'invalid_signature', FALSE, $2::jsonb, 'ignored', 'Invalid Paystack webhook signature')
			ON CONFLICT (provider, provider_event_id) DO NOTHING`,
			eventID, string(raw),
		)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid webhook signature"})
		return
	}

	var payload paystackWebhookPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid webhook payload"})
		return
	}
	reference := strings.TrimSpace(payload.Data.Reference)
	eventID := reference
	if payload.Data.ID != nil {
		eventID = strings.TrimSpace(stringifyWebhookID(payload.Data.ID))
	}
	if eventID == "" {
		eventID = sha256Hex(raw)
	}
	eventType := strings.TrimSpace(payload.Event)
	if eventType == "" {
		eventType = "unknown"
	}

	tx, err := s.database.Begin(r.Context())
	if err != nil {
		s.logger.Error("payment_webhook_begin_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var eventStatus string
	err = tx.QueryRow(r.Context(), `
		INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
		VALUES ('paystack', $1, $2, TRUE, $3::jsonb, 'received')
		ON CONFLICT (provider, provider_event_id) DO NOTHING
		RETURNING status`,
		eventID, eventType, string(raw),
	).Scan(&eventStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		if _, err := tx.Exec(r.Context(), `
			UPDATE webhook_events
			SET processed_at = COALESCE(processed_at, NOW()), status = 'processed'
			WHERE provider = 'paystack' AND provider_event_id = $1`,
			eventID,
		); err != nil {
			s.logger.Error("duplicate_payment_webhook_update_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
			return
		}
		if err := tx.Commit(r.Context()); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"processed": true})
		return
	}
	if err != nil {
		s.logger.Error("payment_webhook_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store webhook"})
		return
	}

	if eventType != "charge.success" || reference == "" {
		_, _ = tx.Exec(r.Context(), `UPDATE webhook_events SET status='ignored', processed_at=NOW() WHERE provider='paystack' AND provider_event_id=$1`, eventID)
		if err := tx.Commit(r.Context()); err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
			return
		}
		writeJSON(w, http.StatusOK, map[string]bool{"ignored": true})
		return
	}
	verified, err := s.paystack.VerifyIncomingPayment(r.Context(), reference)
	if err != nil {
		_, _ = tx.Exec(r.Context(), `
			UPDATE webhook_events
			SET status='failed', error_message='Provider verification failed', processed_at=NOW()
			WHERE provider='paystack' AND provider_event_id=$1`,
			eventID,
		)
		if commitErr := tx.Commit(r.Context()); commitErr == nil {
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to verify incoming payment"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
		return
	}
	accountNumber := verified.AccountNumber
	var collectionAccountID, userID string
	err = tx.QueryRow(r.Context(), `
		SELECT id::text, user_id::text
		FROM collection_accounts
		WHERE account_number = $1 AND status = 'active'
		FOR UPDATE`,
		accountNumber,
	).Scan(&collectionAccountID, &userID)
	if errors.Is(err, pgx.ErrNoRows) {
		_, _ = tx.Exec(r.Context(), `
			UPDATE webhook_events
			SET status='ignored', error_message='No active collection account matched provider account', processed_at=NOW()
			WHERE provider='paystack' AND provider_event_id=$1`,
			eventID,
		)
		if err := tx.Commit(r.Context()); err == nil {
			writeJSON(w, http.StatusOK, map[string]bool{"ignored": true})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
		return
	}
	if err != nil {
		s.logger.Error("payment_collection_account_lookup_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
		return
	}

	var cycleID string
	err = tx.QueryRow(r.Context(), `
		INSERT INTO salary_cycles (
			user_id, collection_account_id, provider_reference, sender_name, sender_bank,
			gross_amount_kobo, remaining_amount_kobo, status
		)
		VALUES ($1, $2, $3, $4, '', $5, $5, 'received')
		ON CONFLICT (user_id, provider_reference) DO NOTHING
		RETURNING id::text`,
		userID, collectionAccountID, verified.Reference, verified.SenderName, verified.AmountKobo,
	).Scan(&cycleID)
	if errors.Is(err, pgx.ErrNoRows) {
		_, _ = tx.Exec(r.Context(), `
			UPDATE webhook_events SET status='processed', processed_at=NOW()
			WHERE provider='paystack' AND provider_event_id=$1`,
			eventID,
		)
		_ = tx.Commit(r.Context())
		writeJSON(w, http.StatusOK, map[string]bool{"processed": true})
		return
	}
	if err != nil {
		s.logger.Error("salary_cycle_record_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to record incoming payment"})
		return
	}

	var kycStatus string
	if err := tx.QueryRow(r.Context(), `SELECT status FROM kyc_records WHERE user_id=$1`, userID).Scan(&kycStatus); err != nil {
		kycStatus = "unverified"
	}
	if kycStatus != "verified" {
		// Funds remain in the received/held state until KYC is verified.
		_, _ = tx.Exec(r.Context(), `
			UPDATE salary_cycles SET failure_reason='Held pending KYC approval', updated_at=NOW() WHERE id=$1`,
			cycleID,
		)
	}

	var ledgerTransactionID string
	err = tx.QueryRow(r.Context(), `
		INSERT INTO ledger_transactions (
			user_id, salary_cycle_id, reference, tx_type, description, status
		)
		VALUES ($1, $2, $3, 'salary_inflow', 'Verified incoming salary', 'posted')
		ON CONFLICT (reference) DO NOTHING
		RETURNING id::text`,
		userID, cycleID, "INFLOW:"+verified.Reference,
	).Scan(&ledgerTransactionID)
	if errors.Is(err, pgx.ErrNoRows) {
		s.logger.Error("salary_inflow_duplicate_ledger_reference", "reference", verified.Reference)
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Incoming salary is already recorded"})
		return
	}
	if err != nil {
		s.logger.Error("salary_ledger_create_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to record incoming payment ledger"})
		return
	}
	var collectionAccountDBID, externalFundingAccountDBID string
	if err := tx.QueryRow(r.Context(), `
		SELECT id::text FROM financial_accounts WHERE user_id=$1 AND account_type='collection' AND currency='NGN'`,
		userID,
	).Scan(&collectionAccountDBID); err != nil {
		s.logger.Error("salary_collection_account_missing", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to record incoming payment ledger"})
		return
	}
	if err := tx.QueryRow(r.Context(), `
		SELECT id::text FROM financial_accounts WHERE user_id=$1 AND account_type='external_funding' AND currency='NGN'`,
		userID,
	).Scan(&externalFundingAccountDBID); err != nil {
		s.logger.Error("salary_external_funding_account_missing", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to record incoming payment ledger"})
		return
	}
	entries := [][4]any{
		{ledgerTransactionID, collectionAccountDBID, "credit", verified.AmountKobo},
		{ledgerTransactionID, externalFundingAccountDBID, "debit", verified.AmountKobo},
	}
	if err := ledger.Validate([]ledger.Entry{
		{FinancialAccountID: collectionAccountDBID, Direction: "credit", AmountKobo: verified.AmountKobo},
		{FinancialAccountID: externalFundingAccountDBID, Direction: "debit", AmountKobo: verified.AmountKobo},
	}); err != nil {
		s.logger.Error("salary_inflow_ledger_unbalanced", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to balance incoming payment ledger"})
		return
	}
	for _, entry := range entries {
		if _, err := tx.Exec(r.Context(), `
			INSERT INTO ledger_entries (ledger_transaction_id, financial_account_id, direction, amount_kobo)
			VALUES ($1, $2, $3, $4)`,
			entry[0], entry[1], entry[2], entry[3],
		); err != nil {
			s.logger.Error("salary_ledger_entry_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to record incoming payment ledger"})
			return
		}
	}
	if _, err := tx.Exec(r.Context(), `
		UPDATE financial_accounts
		SET balance_kobo = balance_kobo + $1, updated_at=NOW()
		WHERE id=$2`,
		verified.AmountKobo, collectionAccountDBID,
	); err != nil {
		s.logger.Error("collection_account_balance_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update collection balance"})
		return
	}
	if _, err := tx.Exec(r.Context(), `
		UPDATE financial_accounts
		SET balance_kobo = balance_kobo - $1, updated_at=NOW()
		WHERE id=$2`,
		verified.AmountKobo, externalFundingAccountDBID,
	); err != nil {
		s.logger.Error("external_funding_account_balance_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update funding balance"})
		return
	}
	if _, err := tx.Exec(r.Context(), `
		UPDATE webhook_events SET status='processed', processed_at=NOW()
		WHERE provider='paystack' AND provider_event_id=$1`,
		eventID,
	); err != nil {
		s.logger.Error("payment_webhook_complete_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to complete webhook"})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("payment_webhook_commit_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to complete webhook"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"processed": true})
}

func stringifyWebhookID(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	case float64:
		return strings.TrimSuffix(strings.TrimSuffix(jsonNumber(typed), ".0"), ".")
	default:
		encoded, _ := json.Marshal(typed)
		return string(encoded)
	}
}

func jsonNumber(value float64) string {
	encoded, _ := json.Marshal(value)
	return string(encoded)
}

func sha256Hex(raw []byte) string {
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:])
}
