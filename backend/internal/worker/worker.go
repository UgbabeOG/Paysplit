package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
)

type Worker struct {
	db       *pgxpool.Pool
	splits   *splits.Service
	gateway  splits.PaymentGateway
	notifier *notifications.Service
	logger   *slog.Logger
	workerID string
	interval time.Duration

	mu      sync.Mutex
	running bool
}

func New(db *pgxpool.Pool, splitSvc *splits.Service, gateway splits.PaymentGateway, notifier *notifications.Service, logger *slog.Logger, interval time.Duration) *Worker {
	if logger == nil {
		logger = slog.Default()
	}
	if interval <= 0 {
		interval = 15 * time.Second
	}
	return &Worker{
		db:       db,
		splits:   splitSvc,
		gateway:  gateway,
		notifier: notifier,
		logger:   logger,
		workerID: "paysplit-go-worker",
		interval: interval,
	}
}

func (w *Worker) Run(ctx context.Context) {
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()

	w.Tick(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.Tick(ctx)
		}
	}
}

func (w *Worker) Tick(ctx context.Context) {
	w.mu.Lock()
	if w.running {
		w.mu.Unlock()
		return
	}
	w.running = true
	w.mu.Unlock()

	defer func() {
		w.mu.Lock()
		w.running = false
		w.mu.Unlock()
	}()

	if w.db == nil {
		return
	}
	_ = w.pollPendingJobs(ctx)
	_ = w.reconcilePendingTransfers(ctx)
	_ = w.sendUpcomingPaydayReminders(ctx)
}

func (w *Worker) pollPendingJobs(ctx context.Context) error {
	for i := 0; i < 5; i++ {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		tx, err := w.db.Begin(ctx)
		if err != nil {
			return err
		}

		var jobID, jobType string
		var payloadBytes []byte
		var attempts, maxAttempts int
		err = tx.QueryRow(ctx, `
			SELECT id::text, job_type, payload, attempts, max_attempts
			FROM processing_jobs
			WHERE (
				status = 'pending' AND next_run_at <= NOW()
			) OR (
				status = 'running' AND locked_at < NOW() - INTERVAL '2 minutes'
			)
			ORDER BY next_run_at ASC
			LIMIT 1
			FOR UPDATE SKIP LOCKED`,
		).Scan(&jobID, &jobType, &payloadBytes, &attempts, &maxAttempts)

		if errors.Is(err, pgx.ErrNoRows) {
			_ = tx.Rollback(ctx)
			break
		}
		if err != nil {
			_ = tx.Rollback(ctx)
			return err
		}

		_, err = tx.Exec(ctx, `
			UPDATE processing_jobs
			SET status = 'running', locked_at = NOW(), locked_by = $1,
			    attempts = attempts + 1, updated_at = NOW()
			WHERE id = $2`,
			w.workerID, jobID,
		)
		if err != nil {
			_ = tx.Rollback(ctx)
			return err
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}

		var payload struct {
			SalaryCycleID string `json:"salaryCycleId"`
			UserID        string `json:"userId"`
		}
		_ = json.Unmarshal(payloadBytes, &payload)

		var procErr error
		if jobType == "split_salary_cycle" && payload.SalaryCycleID != "" && payload.UserID != "" {
			_, procErr = w.splits.ProcessSalaryCycle(ctx, payload.SalaryCycleID, payload.UserID, "retry")
		}

		if procErr == nil {
			_, _ = w.db.Exec(ctx, `
				UPDATE processing_jobs
				SET status = 'completed', locked_at = NULL, locked_by = '', last_error = '', updated_at = NOW()
				WHERE id = $1`,
				jobID,
			)
		} else {
			nextAttempts := attempts + 1
			nextStatus := "pending"
			if nextAttempts >= maxAttempts {
				nextStatus = "failed"
			}
			backoffSec := minInt(300, 15*(1<<minInt(nextAttempts, 5)))
			_, _ = w.db.Exec(ctx, `
				UPDATE processing_jobs
				SET status = $1, last_error = $2, locked_at = NULL, locked_by = '',
				    next_run_at = NOW() + make_interval(secs => $3), updated_at = NOW()
				WHERE id = $4`,
				nextStatus, procErr.Error(), backoffSec, jobID,
			)
		}
	}
	return nil
}

func (w *Worker) reconcilePendingTransfers(ctx context.Context) error {
	if w.gateway == nil {
		return nil
	}
	rows, err := w.db.Query(ctx, `
		SELECT id::text, COALESCE(allocation_id::text, ''), user_id::text, COALESCE(salary_cycle_id::text, ''),
		       destination_label, amount_kobo, COALESCE(provider_reference, '')
		FROM payment_transactions
		WHERE tx_type = 'beneficiary_transfer'
		  AND status IN ('unknown', 'processing', 'reconciliation_required')
		  AND provider_reference <> ''
		  AND updated_at < NOW() - INTERVAL '15 seconds'
		LIMIT 10`)
	if err != nil {
		return err
	}
	type item struct {
		id, allocID, userID, cycleID, label, ref string
		amountKobo                               int64
	}
	var items []item
	for rows.Next() {
		var it item
		if err := rows.Scan(&it.id, &it.allocID, &it.userID, &it.cycleID, &it.label, &it.amountKobo, &it.ref); err == nil {
			items = append(items, it)
		}
	}
	rows.Close()

	for _, it := range items {
		verified, err := w.gateway.VerifyTransfer(ctx, it.ref)
		if err != nil {
			continue
		}
		if verified.Status == "successful" {
			_ = w.splits.SettleBeneficiaryTransferSuccess(ctx, it.id, it.allocID, it.userID, it.cycleID, it.amountKobo, it.label, verified.Reference, verified.TransferCode)
			if it.cycleID != "" {
				_, _, _, _, _, _ = w.splits.RecomputeCycleStatus(ctx, it.cycleID)
			}
		} else if verified.Status == "failed" {
			reason := verified.FailureReason
			if reason == "" {
				reason = "Transfer failed upon reconciliation"
			}
			_ = w.splits.MarkBeneficiaryTransferFailed(ctx, it.id, it.allocID, reason)
			if it.cycleID != "" {
				_, _, _, _, _, _ = w.splits.RecomputeCycleStatus(ctx, it.cycleID)
			}
		}
	}
	return nil
}

// Sends informational payday reminders only. Never creates salary cycles or initiates automatic splits.
func (w *Worker) sendUpcomingPaydayReminders(ctx context.Context) error {
	if w.notifier == nil {
		return nil
	}
	now := time.Now().UTC()
	year, month, day := now.Date()
	lastDayOfMonth := time.Date(year, month+1, 0, 0, 0, 0, 0, time.UTC).Day()

	rows, err := w.db.Query(ctx, `
		SELECT sp.user_id::text, u.email, sp.pay_day_of_month, sp.expected_salary_kobo
		FROM salary_profiles sp
		JOIN users u ON u.id = sp.user_id
		WHERE u.email_verified = TRUE`)
	if err != nil {
		return err
	}
	type profile struct {
		userID, email string
		payDay        int
		expectedKobo  int64
	}
	var profiles []profile
	for rows.Next() {
		var p profile
		if err := rows.Scan(&p.userID, &p.email, &p.payDay, &p.expectedKobo); err == nil {
			profiles = append(profiles, p)
		}
	}
	rows.Close()

	for _, p := range profiles {
		targetDay := p.payDay
		if targetDay > lastDayOfMonth {
			targetDay = lastDayOfMonth
		}
		daysUntil := targetDay - day
		if daysUntil == 3 || daysUntil == 0 {
			var recentCnt int
			_ = w.db.QueryRow(ctx, `
				SELECT COUNT(*) FROM notifications
				WHERE user_id = $1 AND category = 'upcoming_salary_reminder' AND created_at > NOW() - INTERVAL '2 days'`,
				p.userID,
			).Scan(&recentCnt)
			if recentCnt == 0 {
				whenLabel := fmt.Sprintf("in %d days (Day %d)", daysUntil, targetDay)
				if daysUntil == 0 {
					whenLabel = fmt.Sprintf("today (Day %d)", targetDay)
				}
				_ = w.notifier.NotifyUser(ctx, notifications.NotifyInput{
					UserID:   p.userID,
					Email:    p.email,
					Category: "upcoming_salary_reminder",
					Title:    "Upcoming Expected Salary Date",
					Message:  fmt.Sprintf("Your expected salary (%s) is scheduled for %s. Splits will run automatically only after verified funds arrive in your collection account.", security.FormatNGNFromKobo(p.expectedKobo), whenLabel),
				})
			}
		} else if daysUntil == -2 {
			monthStart := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
			var cycleCnt int
			_ = w.db.QueryRow(ctx, `
				SELECT COUNT(*) FROM salary_cycles
				WHERE user_id = $1 AND received_at >= $2`,
				p.userID, monthStart,
			).Scan(&cycleCnt)
			if cycleCnt == 0 {
				var noticeCnt int
				_ = w.db.QueryRow(ctx, `
					SELECT COUNT(*) FROM notifications
					WHERE user_id = $1 AND category = 'missed_payday_notice' AND created_at > NOW() - INTERVAL '7 days'`,
					p.userID,
				).Scan(&noticeCnt)
				if noticeCnt == 0 {
					_ = w.notifier.NotifyUser(ctx, notifications.NotifyInput{
						UserID:   p.userID,
						Email:    p.email,
						Category: "missed_payday_notice",
						Title:    "Expected Salary Not Yet Received",
						Message:  fmt.Sprintf("Your expected payday (Day %d) has passed and no incoming salary deposit has arrived yet. No split has been triggered.", targetDay),
					})
				}
			}
		}
	}
	return nil
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

var _ = paystack.TransferResult{}
