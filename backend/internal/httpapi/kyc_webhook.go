package httpapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/UgbabeOG/Paysplit/backend/internal/providers/dojah"
)

func (s *Server) dojahWebhook(w http.ResponseWriter, r *http.Request) {
	raw, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid KYC webhook body"})
		return
	}

	sig := r.Header.Get("x-dojah-signature")
	if sig == "" {
		sig = r.Header.Get("dojah-signature")
	}
	if !dojah.VerifyWebhookSignature(raw, sig, s.dojahWebhookSecret) {
		writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid KYC webhook signature"})
		return
	}

	var payload struct {
		ReferenceID        string `json:"reference_id"`
		VerificationStatus string `json:"verification_status"`
		Event              string `json:"event"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid KYC webhook JSON"})
		return
	}

	eventID := "dojah:" + payload.ReferenceID + ":" + payload.VerificationStatus
	var webhookID string
	err = s.database.QueryRow(r.Context(), `
		INSERT INTO webhook_events (provider, provider_event_id, event_type, signature_valid, payload, status)
		VALUES ('dojah', $1, $2, TRUE, $3::jsonb, 'received')
		ON CONFLICT (provider, provider_event_id) DO NOTHING
		RETURNING id::text`,
		eventID, fallbackStr(payload.Event, "kyc.update"), string(raw),
	).Scan(&webhookID)
	if errors.Is(err, pgx.ErrNoRows) {
		retryErr := s.database.QueryRow(r.Context(), `
			UPDATE webhook_events SET status = 'received', error_message = ''
			WHERE provider = 'dojah' AND provider_event_id = $1 AND status = 'failed'
			RETURNING id::text`,
			eventID,
		).Scan(&webhookID)
		if errors.Is(retryErr, pgx.ErrNoRows) {
			writeJSON(w, http.StatusOK, map[string]any{"received": true, "duplicate": true})
			return
		}
	} else if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store KYC webhook"})
		return
	}

	if strings.TrimSpace(payload.ReferenceID) != "" {
		mappedStatus := dojah.ParseWebhookStatus(payload.VerificationStatus)
		var userID string
		err := s.database.QueryRow(r.Context(), `
			UPDATE kyc_records
			SET status = $1,
			    verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE verified_at END,
			    updated_at = NOW()
			WHERE provider_reference = $2
			RETURNING user_id::text`,
			mappedStatus, payload.ReferenceID,
		).Scan(&userID)
		if err == nil && mappedStatus == "verified" && s.splits != nil {
			_ = s.splits.EnqueueHeldSalaryCycles(r.Context(), userID)
		}
	}

	_, _ = s.database.Exec(r.Context(), `UPDATE webhook_events SET status = 'processed', processed_at = NOW() WHERE id = $1`, webhookID)
	writeJSON(w, http.StatusOK, map[string]bool{"received": true})
}
