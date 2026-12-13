package notifications

import (
	"bytes"
	"context"
	"encoding/json"
	"html"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

var mandatoryCategories = map[string]struct{}{
	"email_verification":  {},
	"password_reset":      {},
	"password_changed":    {},
	"kyc_submitted":       {},
	"kyc_verified":        {},
	"kyc_rejected":        {},
	"kyc_blocked_deposit": {},
	"salary_received":     {},
}

type NotifyInput struct {
	UserID    string
	Email     string
	Category  string
	Title     string
	Message   string
	SendEmail *bool
}

type Service struct {
	db        *pgxpool.Pool
	apiKey    string
	fromEmail string
	client    *http.Client
	baseURL   string
}

func NewService(db *pgxpool.Pool, apiKey, fromEmail string) *Service {
	from := strings.TrimSpace(fromEmail)
	if from == "" {
		from = "PaySplit <onboarding@resend.dev>"
	}
	return &Service{
		db:        db,
		apiKey:    strings.TrimSpace(apiKey),
		fromEmail: from,
		client:    &http.Client{Timeout: 10 * time.Second},
		baseURL:   "https://api.resend.com",
	}
}

func (s *Service) IsEmailConfigured() bool {
	return s != nil && s.apiKey != ""
}

func (s *Service) NotifyUser(ctx context.Context, input NotifyInput) error {
	if s == nil || s.db == nil || input.UserID == "" {
		return nil
	}

	prefAllowEmail := true
	if _, mandatory := mandatoryCategories[input.Category]; !mandatory {
		var rawPrefs []byte
		if err := s.db.QueryRow(ctx, `SELECT notification_preferences FROM users WHERE id = $1`, input.UserID).Scan(&rawPrefs); err == nil && len(rawPrefs) > 0 {
			var prefs map[string]bool
			if json.Unmarshal(rawPrefs, &prefs) == nil {
				switch input.Category {
				case "split_completed":
					if v, ok := prefs["monthlySplitSummaryEmail"]; ok {
						prefAllowEmail = v
					}
				case "upcoming_salary_reminder", "missed_payday_notice":
					if v, ok := prefs["upcomingSalaryAlerts"]; ok {
						prefAllowEmail = v
					}
				case "transfer_failed", "split_partially_completed":
					if v, ok := prefs["allocationFailureAlerts"]; ok {
						prefAllowEmail = v
					}
				}
			}
		}
	}

	wantEmail := true
	if input.SendEmail != nil {
		wantEmail = *input.SendEmail
	}
	shouldSendEmail := wantEmail && prefAllowEmail && strings.TrimSpace(input.Email) != ""

	emailStatus := "not_requested"
	emailProviderID := ""
	emailError := ""

	if shouldSendEmail {
		if s.apiKey == "" {
			emailStatus = "skipped_no_key"
		} else {
			id, errMsg := s.sendResendEmail(ctx, input.Email, "PaySplit: "+input.Title, renderEmailHTML(input.Title, input.Message))
			if errMsg != "" {
				emailStatus = "failed"
				emailError = errMsg
			} else {
				emailStatus = "sent"
				emailProviderID = id
			}
		}
	}

	_, err := s.db.Exec(ctx, `
		INSERT INTO notifications (user_id, category, title, message, email_status, email_provider_id, email_error)
		VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		input.UserID, input.Category, input.Title, input.Message, emailStatus, emailProviderID, emailError,
	)
	return err
}

func (s *Service) sendResendEmail(ctx context.Context, to, subject, htmlBody string) (string, string) {
	payload, _ := json.Marshal(map[string]any{
		"from":    s.fromEmail,
		"to":      []string{to},
		"subject": subject,
		"html":    htmlBody,
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.baseURL+"/emails", bytes.NewReader(payload))
	if err != nil {
		return "", err.Error()
	}
	req.Header.Set("Authorization", "Bearer "+s.apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return "", "email delivery request failed"
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", "Resend returned non-2xx status"
	}
	var out struct {
		ID string `json:"id"`
	}
	_ = json.Unmarshal(body, &out)
	return out.ID, ""
}

func renderEmailHTML(title, message string) string {
	return `<div style="font-family:sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">` +
		`<h2 style="margin:0 0 12px;font-size:20px;">` + html.EscapeString(title) + `</h2>` +
		`<p style="margin:0 0 16px;line-height:1.6;color:#334155;">` + html.EscapeString(message) + `</p>` +
		`<hr style="border:none;border-top:1px solid #e2e8f0;margin:20px 0;" />` +
		`<p style="font-size:12px;color:#64748b;">Automated notification from PaySplit.</p></div>`
}
