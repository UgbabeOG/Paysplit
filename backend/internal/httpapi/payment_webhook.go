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

// monnifyWebhookPayload mirrors Monnify's transaction notification envelope.
// Amounts arrive in naira; conversion to kobo happens in the provider client
// during API verification, never from the webhook body alone.
type monnifyWebhookPayload struct {
	EventType string `json:"eventType"`
	EventData struct {
		TransactionReference string `json:"transactionReference"`
		PaymentReference     string `json:"paymentReference"`
		Reference            string `json:"reference"`
		PaymentStatus        string `json:"paymentStatus"`
		PaymentMethod        string `json:"paymentMethod"`
		PaidOn               string `json:"paidOn"`
		Product              struct {
			Reference string `json:"reference"`
			Type      string `json:"type"`
		} `json:"product"`
		DestinationAccountInformation struct {
			AccountNumber string `json:"accountNumber"`
		} `json:"destinationAccountInformation"`
		PaymentSourceInformation []struct {
			AccountName string `json:"accountName"`
			BankName    string `json:"bankName"`
		} `json:"paymentSourceInformation"`
		Customer struct {
			Name  string `json:"name"`
			Email string `json:"email"`
		} `json:"customer"`
	} `json:"eventData"`
}

type signaturePolicy interface {
	SignatureRequired() bool
}

// monnifyWebhook processes Monnify notifications. The raw body is verified
// with HMAC-SHA512 (header monnify-signature) whenever a signature is present,
// and always required in live mode. Every collection notification is
// independently re-verified through the Monnify API before any value is
// recorded, and events are deduplicated on the provider transaction reference.
func (s *Server) monnifyWebhook(w http.ResponseWriter, r *http.Request) {
	if s.paystack == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Payment provider is not configured"})
		return
	}
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid webhook body"})
		return
	}
	signature := strings.TrimSpace(r.Header.Get("monnify-signature"))
	signatureValid := s.paystack.VerifyWebhookSignature(raw, signature)
	required := true
	if policy, ok := s.paystack.(signaturePolicy); ok {
		required = policy.SignatureRequired()
	}
	if (signature != "" && !signatureValid) || (signature == "" && required) {
		eventID := "invalid-" + sha256Hex(raw)
		_, _ = s.database.Exec(r.Context(), `
			INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status, error_message)
			VALUES ('monnify', $1, 'invalid_signature', FALSE, $2::jsonb, 'ignored', 'Invalid Monnify webhook signature')
			ON CONFLICT (provider, provider_event_id) DO NOTHING`,
			eventID, string(raw),
		)
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid webhook signature"})
		return
	}

	var payload monnifyWebhookPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid webhook payload"})
		return
	}

	transactionReference := strings.TrimSpace(payload.EventData.TransactionReference)
	paymentReference := strings.TrimSpace(payload.EventData.PaymentReference)
	eventReference := fallbackStr(transactionReference, fallbackStr(paymentReference, strings.TrimSpace(payload.EventData.Reference)))
	eventType := strings.TrimSpace(payload.EventType)
	if eventType == "" {
		eventType = "unknown"
	}
	eventID := eventType + ":" + fallbackStr(eventReference, sha256Hex(raw))

	var webhookID string
	err = s.database.QueryRow(r.Context(), `
		INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
		VALUES ('monnify', $1, $2, $3, $4::jsonb, 'received')
		ON CONFLICT (provider, provider_event_id) DO NOTHING
		RETURNING id::text`,
		eventID, eventType, signatureValid, string(raw),
	).Scan(&webhookID)
	if errors.Is(err, pgx.ErrNoRows) {
		// Allow retry if previously marked 'failed'
		retryErr := s.database.QueryRow(r.Context(), `
			UPDATE webhook_events SET status = 'received', error_message = ''
			WHERE provider = 'monnify' AND provider_event_id = $1 AND status = 'failed'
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

	switch {
	case strings.EqualFold(eventType, "SUCCESSFUL_TRANSACTION"):
		if eventReference != "" {
			verified, verifyErr := s.paystack.VerifyIncomingPayment(r.Context(), eventReference)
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

			accountNumber := fallbackStr(verified.AccountNumber, payload.EventData.DestinationAccountInformation.AccountNumber)
			channel := strings.ToLower(strings.TrimSpace(verified.Channel))
			if channel != "" && channel != "reserved_account" {
				webhookStatus = "ignored"
				webhookError = "Non-reserved-account channel ignored: " + channel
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
					senderName := payload.EventData.Customer.Name
					senderBank := ""
					if len(payload.EventData.PaymentSourceInformation) > 0 {
						senderName = fallbackStr(payload.EventData.PaymentSourceInformation[0].AccountName, senderName)
						senderBank = payload.EventData.PaymentSourceInformation[0].BankName
					}
					res, recErr := s.splits.RecordIncomingSalaryPayment(r.Context(), splits.IncomingSalaryInput{
						UserID:              userID,
						CollectionAccountID: caID,
						ProviderReference:   verified.Reference,
						GrossAmountKobo:     verified.AmountKobo,
						SenderName:          fallbackStr(verified.SenderName, senderName),
						SenderBank:          fallbackStr(verified.SenderBank, senderBank),
						ReceivedAt:          fallbackStr(verified.PaidAt, payload.EventData.PaidOn),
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

	case strings.Contains(strings.ToUpper(eventType), "DISBURSE"):
		if eventReference != "" && s.paystackFull != nil && s.splits != nil {
			verified, verifyErr := s.paystackFull.VerifyTransfer(r.Context(), eventReference)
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
					eventReference,
				).Scan(&txID, &allocID, &userID, &cycleID, &destLabel, &amtKobo, &txStatus)
				if findErr == nil {
					webhookStatus = "processed"
					if verified.Status == "successful" && txStatus != "successful" && txStatus != "reversed" {
						_ = s.splits.SettleBeneficiaryTransferSuccess(r.Context(), txID, allocID, userID, cycleID, amtKobo, destLabel, verified.Reference, verified.TransferCode)
						if cycleID != "" {
							_, _, _, _, _, _ = s.splits.RecomputeCycleStatus(r.Context(), cycleID)
						}
					} else if verified.Status == "failed" && txStatus != "successful" && txStatus != "reversed" {
						reason := fallbackStr(verified.FailureReason, "Transfer failed")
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
