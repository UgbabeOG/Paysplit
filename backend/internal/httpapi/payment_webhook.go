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

	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
)

type paystackWebhookPayload struct {
	Event string `json:"event"`
	Data  struct {
		ID            any    `json:"id"`
		Reference     string `json:"reference"`
		TransferCode  string `json:"transfer_code"`
		Status        string `json:"status"`
		Amount        int64  `json:"amount"`
		Channel       string `json:"channel"`
		Reason        string `json:"reason"`
		PaidAt        string `json:"paid_at"`
		Authorization struct {
			ReceiverAccountNumber string `json:"receiver_bank_account_number"`
			SenderBank            string `json:"sender_bank"`
			SenderName            string `json:"sender_name"`
		} `json:"authorization"`
		Metadata struct {
			ReceiverAccountNumber string `json:"receiver_account_number"`
		} `json:"metadata"`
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
	eventType := strings.TrimSpace(payload.Event)
	if eventType == "" {
		eventType = "unknown"
	}
	eventID := eventType + ":" + fallbackStr(stringifyWebhookID(payload.Data.ID), fallbackStr(reference, sha256Hex(raw)))

	var webhookID string
	err = s.database.QueryRow(r.Context(), `
		INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
		VALUES ('paystack', $1, $2, TRUE, $3::jsonb, 'received')
		ON CONFLICT (provider, provider_event_id) DO NOTHING
		RETURNING id::text`,
		eventID, eventType, string(raw),
	).Scan(&webhookID)
	if errors.Is(err, pgx.ErrNoRows) {
		// Allow retry if previously marked 'failed'
		retryErr := s.database.QueryRow(r.Context(), `
			UPDATE webhook_events SET status = 'received', error_message = ''
			WHERE provider = 'paystack' AND provider_event_id = $1 AND status = 'failed'
			RETURNING id::text`,
			eventID,
		).Scan(&webhookID)
		if errors.Is(retryErr, pgx.ErrNoRows) {
			writeJSON(w, http.StatusOK, map[string]any{"received": true, "duplicate": true, "processed": true})
			return
		}
		if retryErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to process webhook"})
			return
		}
	} else if err != nil {
		s.logger.Error("payment_webhook_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store webhook"})
		return
	}

	webhookStatus := "ignored"
	webhookError := ""

	switch eventType {
	case "charge.success":
		if reference != "" {
			verified, verifyErr := s.paystack.VerifyIncomingPayment(r.Context(), reference)
			if verifyErr != nil {
				webhookStatus = "failed"
				webhookError = "Provider incoming payment verification failed"
				_, _ = s.database.Exec(r.Context(), `
					UPDATE webhook_events SET status=$1, error_message=$2, processed_at=NOW() WHERE id=$3`,
					webhookStatus, webhookError, webhookID,
				)
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to verify incoming payment"})
				return
			}

			accountNumber := fallbackStr(verified.AccountNumber, fallbackStr(payload.Data.Authorization.ReceiverAccountNumber, payload.Data.Metadata.ReceiverAccountNumber))
			channel := strings.ToLower(strings.TrimSpace(fallbackStr(verified.Channel, payload.Data.Channel)))
			if channel != "" && channel != "dedicated_nuban" {
				webhookStatus = "ignored"
				webhookError = "Non-dedicated_nuban channel ignored: " + channel
			} else if accountNumber == "" {
				webhookStatus = "ignored"
				webhookError = "Missing receiver collection account number"
			} else {
				var caID, userID string
				lookupErr := s.database.QueryRow(r.Context(), `
					SELECT id::text, user_id::text FROM collection_accounts
					WHERE account_number = $1 AND status = 'active' LIMIT 1`,
					accountNumber,
				).Scan(&caID, &userID)
				if errors.Is(lookupErr, pgx.ErrNoRows) {
					webhookStatus = "ignored"
					webhookError = "No active collection account matched"
				} else if lookupErr != nil {
					webhookStatus = "failed"
					webhookError = lookupErr.Error()
				} else if s.splits != nil {
					res, recErr := s.splits.RecordIncomingSalaryPayment(r.Context(), splits.IncomingSalaryInput{
						UserID:              userID,
						CollectionAccountID: caID,
						ProviderReference:   verified.Reference,
						GrossAmountKobo:     verified.AmountKobo,
						SenderName:          fallbackStr(verified.SenderName, payload.Data.Authorization.SenderName),
						SenderBank:          fallbackStr(verified.SenderBank, payload.Data.Authorization.SenderBank),
						ReceivedAt:          fallbackStr(verified.PaidAt, payload.Data.PaidAt),
					})
					if recErr != nil {
						webhookStatus = "failed"
						webhookError = recErr.Error()
					} else {
						webhookStatus = "processed"
						_ = res
					}
				}
			}
		}

	case "transfer.success", "transfer.failed", "transfer.reversed":
		if reference != "" && s.paystackFull != nil && s.splits != nil {
			verified, verifyErr := s.paystackFull.VerifyTransfer(r.Context(), reference)
			if verifyErr != nil {
				webhookStatus = "failed"
				webhookError = "Transfer verification failed: " + verifyErr.Error()
			} else {
				var txID, allocID, userID, cycleID, destLabel, txStatus string
				var amtKobo int64
				findErr := s.database.QueryRow(r.Context(), `
					SELECT id::text, COALESCE(allocation_id::text, ''), user_id::text,
					       COALESCE(salary_cycle_id::text, ''), destination_label, amount_kobo, status
					FROM payment_transactions WHERE provider_reference = $1 LIMIT 1`,
					reference,
				).Scan(&txID, &allocID, &userID, &cycleID, &destLabel, &amtKobo, &txStatus)
				if findErr == nil {
					webhookStatus = "processed"
					if verified.Status == "successful" && txStatus != "successful" && txStatus != "reversed" {
						_ = s.splits.SettleBeneficiaryTransferSuccess(r.Context(), txID, allocID, userID, cycleID, amtKobo, destLabel, verified.Reference, verified.TransferCode)
						if cycleID != "" {
							_, _, _, _, _, _ = s.splits.RecomputeCycleStatus(r.Context(), cycleID)
						}
					} else if verified.Status == "failed" && txStatus != "successful" && txStatus != "reversed" {
						reason := fallbackStr(verified.FailureReason, fallbackStr(payload.Data.Reason, "Transfer failed"))
						_ = s.splits.MarkBeneficiaryTransferFailed(r.Context(), txID, allocID, reason)
						if cycleID != "" {
							_, _, _, _, _, _ = s.splits.RecomputeCycleStatus(r.Context(), cycleID)
						}
					}
				} else {
					webhookStatus = "ignored"
					webhookError = "No matching transfer leg found"
				}
			}
		}
	}

	_, _ = s.database.Exec(context.Background(), `
		UPDATE webhook_events SET status = $1, error_message = $2, processed_at = NOW() WHERE id = $3`,
		webhookStatus, webhookError, webhookID,
	)

	writeJSON(w, http.StatusOK, map[string]any{
		"received":  true,
		"processed": webhookStatus == "processed",
		"status":    webhookStatus,
	})
}

func stringifyWebhookID(value any) string {
	if value == nil {
		return ""
	}
	switch typed := value.(type) {
	case string:
		return strings.TrimSpace(typed)
	case float64:
		encoded, _ := json.Marshal(typed)
		return strings.TrimSuffix(strings.TrimSuffix(string(encoded), ".0"), ".")
	default:
		encoded, _ := json.Marshal(typed)
		return strings.Trim(string(encoded), `"`)
	}
}

func sha256Hex(raw []byte) string {
	hash := sha256.Sum256(raw)
	return hex.EncodeToString(hash[:])
}
