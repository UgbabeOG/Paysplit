package splits

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"sync"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/UgbabeOG/Paysplit/backend/internal/allocations"
	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
)

type PaymentGateway interface {
	CreateTransferRecipient(context.Context, paystack.TransferRecipientInput) (paystack.TransferRecipientResult, error)
	InitiateTransfer(context.Context, paystack.InitiateTransferInput) (paystack.TransferResult, error)
	VerifyTransfer(context.Context, string) (paystack.TransferResult, error)
}

type KYCBlockedError struct {
	KYCStatus string
	Message   string
}

func (e *KYCBlockedError) Error() string {
	return e.Message
}

type ValidationError struct {
	Message string
	Details []string
}

func (e *ValidationError) Error() string {
	return e.Message
}

type ConflictError struct {
	Message string
	Code    string
}

func (e *ConflictError) Error() string {
	return e.Message
}

type IncomingSalaryInput struct {
	UserID              string
	CollectionAccountID string
	ProviderReference   string
	GrossAmountKobo     int64
	SenderName          string
	SenderBank          string
	ReceivedAt          string
	TriggerAutoSplit    *bool
}

type RecordSalaryResult struct {
	SalaryCycleID     string
	Duplicate         bool
	AutoSplitExecuted bool
	CycleStatus       string
	KYCBlocked        bool
	ErrorMessage      string
}

type ProcessCycleResult struct {
	CycleID          string                       `json:"cycleId"`
	CycleStatus      string                       `json:"cycleStatus"`
	AlreadyCompleted bool                         `json:"alreadyCompleted"`
	AllocatedKobo    int64                        `json:"allocatedKobo"`
	RemainingKobo    int64                        `json:"remainingKobo"`
	Reconciliation   ledger.ReconciliationSummary `json:"reconciliation"`
}

type WalletSummary struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Category    string `json:"category"`
	TargetKobo  int64  `json:"targetKobo"`
	BalanceKobo int64  `json:"balanceKobo"`
	Status      string `json:"status"`
}

type WithdrawResult struct {
	Wallet         WalletSummary                `json:"wallet"`
	TransactionID  string                       `json:"transactionId"`
	FeeKobo        int64                        `json:"feeKobo"`
	NetAmountKobo  int64                        `json:"netAmountKobo"`
	Duplicate      bool                         `json:"duplicate,omitempty"`
	Reconciliation ledger.ReconciliationSummary `json:"reconciliation"`
}

type Service struct {
	db           *pgxpool.Pool
	gateway      PaymentGateway
	notifier     *notifications.Service
	logger       *slog.Logger
	providerName string

	cycleMu sync.Mutex
	locks   map[string]*sync.Mutex
}

func NewService(db *pgxpool.Pool, gateway PaymentGateway, notifier *notifications.Service, logger *slog.Logger) *Service {
	if logger == nil {
		logger = slog.Default()
	}
	return &Service{
		db:           db,
		gateway:      gateway,
		notifier:     notifier,
		logger:       logger,
		providerName: "paystack",
		locks:        make(map[string]*sync.Mutex),
	}
}

func (s *Service) lockForCycle(cycleID string) func() {
	s.cycleMu.Lock()
	m, ok := s.locks[cycleID]
	if !ok {
		m = &sync.Mutex{}
		s.locks[cycleID] = m
	}
	s.cycleMu.Unlock()
	m.Lock()
	return m.Unlock
}

func (s *Service) RecordIncomingSalaryPayment(ctx context.Context, input IncomingSalaryInput) (RecordSalaryResult, error) {
	if input.GrossAmountKobo <= 0 {
		return RecordSalaryResult{}, &ValidationError{Message: "Incoming salary amount must be a positive integer in kobo."}
	}

	var existingID string
	err := s.db.QueryRow(ctx, `
		SELECT id::text FROM salary_cycles WHERE user_id = $1 AND provider_reference = $2`,
		input.UserID, input.ProviderReference,
	).Scan(&existingID)
	if err == nil {
		return RecordSalaryResult{SalaryCycleID: existingID, Duplicate: true}, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return RecordSalaryResult{}, err
	}

	var userEmail string
	_ = s.db.QueryRow(ctx, `SELECT email FROM users WHERE id = $1`, input.UserID).Scan(&userEmail)

	autoSplitEnabled := true
	if input.TriggerAutoSplit != nil {
		autoSplitEnabled = *input.TriggerAutoSplit
	} else {
		var dbAuto bool
		if err := s.db.QueryRow(ctx, `SELECT auto_split_enabled FROM salary_profiles WHERE user_id = $1`, input.UserID).Scan(&dbAuto); err == nil {
			autoSplitEnabled = dbAuto
		}
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return RecordSalaryResult{}, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var receivedAtPtr *string
	if strings.TrimSpace(input.ReceivedAt) != "" {
		v := strings.TrimSpace(input.ReceivedAt)
		receivedAtPtr = &v
	}

	var cycleID string
	err = tx.QueryRow(ctx, `
		INSERT INTO salary_cycles (
			user_id, collection_account_id, provider_reference, sender_name, sender_bank,
			gross_amount_kobo, remaining_amount_kobo, status, received_at
		)
		VALUES ($1, $2, $3, $4, $5, $6, $6, 'received', COALESCE($7::timestamptz, NOW()))
		ON CONFLICT (user_id, provider_reference) DO NOTHING
		RETURNING id::text`,
		input.UserID, input.CollectionAccountID, input.ProviderReference,
		input.SenderName, input.SenderBank, input.GrossAmountKobo, receivedAtPtr,
	).Scan(&cycleID)
	if errors.Is(err, pgx.ErrNoRows) {
		if err := tx.QueryRow(ctx, `SELECT id::text FROM salary_cycles WHERE user_id = $1 AND provider_reference = $2`, input.UserID, input.ProviderReference).Scan(&cycleID); err != nil {
			return RecordSalaryResult{}, err
		}
		_ = tx.Commit(ctx)
		return RecordSalaryResult{SalaryCycleID: cycleID, Duplicate: true}, nil
	}
	if err != nil {
		return RecordSalaryResult{}, err
	}

	senderLabel := strings.TrimSpace(input.SenderName)
	if senderLabel == "" {
		senderLabel = "Employer"
	}
	bankLabel := strings.TrimSpace(input.SenderBank)
	if bankLabel == "" {
		bankLabel = "Bank Transfer"
	}

	ledgerTxID, err := ledger.PostBalancedTransaction(ctx, tx, ledger.TxInput{
		UserID:        input.UserID,
		SalaryCycleID: &cycleID,
		Reference:     "INFLOW:" + input.ProviderReference,
		TxType:        "salary_inflow",
		Description:   fmt.Sprintf("Salary received from %s (%s)", senderLabel, bankLabel),
		Entries: []ledger.AccountEntry{
			{AccountType: "collection", Direction: "debit", AmountKobo: input.GrossAmountKobo},
			{AccountType: "external_funding", Direction: "credit", AmountKobo: input.GrossAmountKobo},
		},
	})
	if err != nil {
		return RecordSalaryResult{}, err
	}

	if _, err := tx.Exec(ctx, `
		INSERT INTO payment_transactions (
			user_id, salary_cycle_id, tx_type, destination_label, amount_kobo,
			status, idempotency_key, provider, provider_reference, ledger_transaction_id
		)
		VALUES ($1, $2, 'salary_credit', $3, $4, 'successful', $5, $6, $7, $8)`,
		input.UserID, cycleID, fallbackStr(input.SenderName, "Collection Account Credit"),
		input.GrossAmountKobo, "salary:"+input.ProviderReference, s.providerName,
		input.ProviderReference, ledgerTxID,
	); err != nil {
		return RecordSalaryResult{}, err
	}

	var kycStatus string
	if err := tx.QueryRow(ctx, `SELECT status FROM kyc_records WHERE user_id = $1`, input.UserID).Scan(&kycStatus); err != nil {
		kycStatus = "unverified"
	}
	if kycStatus != "verified" {
		_, _ = tx.Exec(ctx, `UPDATE salary_cycles SET failure_reason = 'Held pending KYC approval', updated_at = NOW() WHERE id = $1`, cycleID)
	} else if autoSplitEnabled {
		jobPayload, _ := json.Marshal(map[string]string{"salaryCycleId": cycleID, "userId": input.UserID})
		_, _ = tx.Exec(ctx, `
			INSERT INTO processing_jobs (job_type, idempotency_key, payload, status)
			VALUES ('split_salary_cycle', $1, $2::jsonb, 'pending')
			ON CONFLICT (idempotency_key) DO NOTHING`,
			"split_cycle:"+cycleID, string(jobPayload),
		)
	}

	auditMeta, _ := json.Marshal(map[string]any{
		"grossAmountKobo":   input.GrossAmountKobo,
		"providerReference": input.ProviderReference,
	})
	_, _ = tx.Exec(ctx, `
		INSERT INTO audit_logs (user_id, actor_type, actor_email, action, resource_type, resource_id, metadata)
		VALUES ($1, 'system', '', 'salary_inflow_recorded', 'salary_cycle', $2, $3::jsonb)`,
		input.UserID, cycleID, string(auditMeta),
	)

	if err := tx.Commit(ctx); err != nil {
		return RecordSalaryResult{}, err
	}

	if userEmail != "" && s.notifier != nil {
		_ = s.notifier.NotifyUser(ctx, notifications.NotifyInput{
			UserID:   input.UserID,
			Email:    userEmail,
			Category: "salary_received",
			Title:    "Salary Payment Received",
			Message:  fmt.Sprintf("Your collection account received %s (Ref: %s).", security.FormatNGNFromKobo(input.GrossAmountKobo), input.ProviderReference),
		})
	}

	if !autoSplitEnabled {
		return RecordSalaryResult{SalaryCycleID: cycleID, CycleStatus: "received"}, nil
	}
	if kycStatus != "verified" {
		if userEmail != "" && s.notifier != nil {
			_ = s.notifier.NotifyUser(ctx, notifications.NotifyInput{
				UserID:   input.UserID,
				Email:    userEmail,
				Category: "kyc_blocked_deposit",
				Title:    "Salary Deposit Held Pending Verification",
				Message:  fmt.Sprintf("We received %s in your collection account, but disbursements remain locked until identity verification (status: %s) is approved.", security.FormatNGNFromKobo(input.GrossAmountKobo), kycStatus),
			})
		}
		return RecordSalaryResult{
			SalaryCycleID:     cycleID,
			AutoSplitExecuted: true,
			CycleStatus:       "received",
			KYCBlocked:        true,
			ErrorMessage:      "Held pending KYC verification",
		}, nil
	}

	res, procErr := s.ProcessSalaryCycle(ctx, cycleID, input.UserID, "automatic")
	if procErr != nil {
		var kycErr *KYCBlockedError
		isKYC := errors.As(procErr, &kycErr)
		return RecordSalaryResult{
			SalaryCycleID:     cycleID,
			AutoSplitExecuted: true,
			CycleStatus:       "received",
			KYCBlocked:        isKYC,
			ErrorMessage:      procErr.Error(),
		}, nil
	}
	return RecordSalaryResult{
		SalaryCycleID:     cycleID,
		AutoSplitExecuted: true,
		CycleStatus:       res.CycleStatus,
	}, nil
}

func (s *Service) LoadUserAllocationRules(ctx context.Context, userID string) ([]allocations.Rule, error) {
	return loadRulesWithQueryer(ctx, s.db, userID)
}

func loadRulesWithQueryer(ctx context.Context, q ledger.QueryRunner, userID string) ([]allocations.Rule, error) {
	rows, err := q.Query(ctx, `
		SELECT
			ar.id::text, ar.name, ar.destination_type,
			COALESCE(ar.beneficiary_id::text, ''), COALESCE(ar.savings_wallet_id::text, ''),
			COALESCE(b.name, sw.name, 'Inactive destination'),
			ar.rule_type, COALESCE(ar.fixed_amount_kobo, 0), COALESCE(ar.percentage_bps, 0),
			ar.priority, ar.created_at::text, ar.is_active, COALESCE(ar.status, CASE WHEN ar.is_active THEN 'active' ELSE 'paused' END),
			COALESCE(b.is_active, sw.status <> 'paused', FALSE)
		FROM allocation_rules ar
		LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id
		LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id
		WHERE ar.user_id = $1
		ORDER BY ar.priority ASC, ar.created_at ASC, ar.id ASC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	rules := make([]allocations.Rule, 0)
	for rows.Next() {
		var r allocations.Rule
		var status string
		var dbActive bool
		if err := rows.Scan(
			&r.ID, &r.Name, &r.DestinationType,
			&r.BeneficiaryID, &r.SavingsWalletID, &r.DestinationLabel,
			&r.RuleType, &r.FixedAmountKobo, &r.PercentageBPS,
			&r.Priority, &r.CreatedAt, &dbActive, &status, &r.DestinationActive,
		); err != nil {
			return nil, err
		}
		r.Active = dbActive && status == "active"
		rules = append(rules, r)
	}
	return rules, rows.Err()
}

func (s *Service) ProcessSalaryCycle(ctx context.Context, cycleID, userID, triggerSource string) (ProcessCycleResult, error) {
	unlock := s.lockForCycle(cycleID)
	defer unlock()

	var kycStatus string
	if err := s.db.QueryRow(ctx, `SELECT status FROM kyc_records WHERE user_id = $1`, userID).Scan(&kycStatus); err != nil {
		kycStatus = "unverified"
	}
	if kycStatus != "verified" {
		meta, _ := json.Marshal(map[string]string{"kycStatus": kycStatus, "triggerSource": triggerSource})
		_, _ = s.db.Exec(ctx, `
			INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
			VALUES ($1, 'user', 'disbursement_blocked_kyc', 'salary_cycle', $2, $3::jsonb)`,
			userID, cycleID, string(meta),
		)
		return ProcessCycleResult{}, &KYCBlockedError{
			KYCStatus: kycStatus,
			Message:   fmt.Sprintf("Financial action blocked: KYC verification is required (current status: %s).", kycStatus),
		}
	}

	var userEmail string
	_ = s.db.QueryRow(ctx, `SELECT email FROM users WHERE id = $1`, userID).Scan(&userEmail)

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ProcessCycleResult{}, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var grossKobo, allocatedKobo, remainingKobo int64
	var cycleStatus string
	err = tx.QueryRow(ctx, `
		SELECT gross_amount_kobo, allocated_amount_kobo, remaining_amount_kobo, status
		FROM salary_cycles
		WHERE id = $1 AND user_id = $2
		FOR UPDATE`,
		cycleID, userID,
	).Scan(&grossKobo, &allocatedKobo, &remainingKobo, &cycleStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return ProcessCycleResult{}, &ValidationError{Message: "Salary cycle not found."}
	}
	if err != nil {
		return ProcessCycleResult{}, err
	}

	if cycleStatus == "completed" {
		recon, reconErr := ledger.ReconcileUserBalances(ctx, tx, userID)
		_ = tx.Commit(ctx)
		if reconErr != nil {
			return ProcessCycleResult{}, reconErr
		}
		return ProcessCycleResult{
			CycleID:          cycleID,
			CycleStatus:      "completed",
			AlreadyCompleted: true,
			AllocatedKobo:    allocatedKobo,
			RemainingKobo:    remainingKobo,
			Reconciliation:   recon,
		}, nil
	}

	var existingAllocCount int
	if err := tx.QueryRow(ctx, `SELECT COUNT(*) FROM allocations WHERE salary_cycle_id = $1`, cycleID).Scan(&existingAllocCount); err != nil {
		return ProcessCycleResult{}, err
	}

	if existingAllocCount == 0 {
		rules, err := loadRulesWithQueryer(ctx, tx, userID)
		if err != nil {
			return ProcessCycleResult{}, err
		}
		preview := allocations.Calculate(grossKobo, rules)
		if !preview.IsValid {
			return ProcessCycleResult{}, &ValidationError{
				Message: "Allocation rules validation failed.",
				Details: preview.ValidationErrors,
			}
		}

		if preview.TotalAllocatedKobo > 0 {
			var collectionBalance int64
			err := tx.QueryRow(ctx, `
				SELECT balance_kobo FROM financial_accounts
				WHERE user_id = $1 AND account_type = 'collection' AND currency = 'NGN'
				FOR UPDATE`,
				userID,
			).Scan(&collectionBalance)
			if err != nil || collectionBalance < preview.TotalAllocatedKobo {
				return ProcessCycleResult{}, &ValidationError{
					Message: fmt.Sprintf("Insufficient collection account balance (%d kobo) for total allocations (%d kobo).", collectionBalance, preview.TotalAllocatedKobo),
				}
			}

			if _, err := ledger.PostBalancedTransaction(ctx, tx, ledger.TxInput{
				UserID:        userID,
				SalaryCycleID: &cycleID,
				Reference:     "RESERVE:" + cycleID,
				TxType:        "allocation_reserve",
				Description:   "Reserve funds for salary cycle allocations",
				Entries: []ledger.AccountEntry{
					{AccountType: "allocation_clearing", Direction: "debit", AmountKobo: preview.TotalAllocatedKobo},
					{AccountType: "collection", Direction: "credit", AmountKobo: preview.TotalAllocatedKobo},
				},
			}); err != nil {
				return ProcessCycleResult{}, err
			}

			for _, item := range preview.Items {
				var benArg, walArg pgtype.Text
				if item.BeneficiaryID != "" {
					benArg = pgtype.Text{String: item.BeneficiaryID, Valid: true}
				}
				if item.SavingsWalletID != "" {
					walArg = pgtype.Text{String: item.SavingsWalletID, Valid: true}
				}
				var allocID string
				err := tx.QueryRow(ctx, `
					INSERT INTO allocations (
						salary_cycle_id, user_id, allocation_rule_id, rule_name, destination_type,
						beneficiary_id, savings_wallet_id, rule_type, percentage_bps, amount_kobo, priority, status, skip_reason
					)
					VALUES ($1, $2, $3, $4, $5, NULLIF($6,'')::uuid, NULLIF($7,'')::uuid, $8, $9, $10, $11, 'pending', '')
					ON CONFLICT (salary_cycle_id, allocation_rule_id) DO NOTHING
					RETURNING id::text`,
					cycleID, userID, item.RuleID, item.RuleName, item.DestinationType,
					benArg, walArg, item.RuleType, item.PercentageBPS, item.AmountKobo, item.Priority,
				).Scan(&allocID)
				if err == nil {
					txType := "beneficiary_transfer"
					provider := s.providerName
					if item.DestinationType == "savings" {
						txType = "savings_transfer"
						provider = "internal_ledger"
					}
					_, err = tx.Exec(ctx, `
						INSERT INTO payment_transactions (
							user_id, salary_cycle_id, allocation_id, beneficiary_id, savings_wallet_id,
							tx_type, destination_label, amount_kobo, status, idempotency_key, provider
						)
						VALUES ($1, $2, $3, NULLIF($4,'')::uuid, NULLIF($5,'')::uuid, $6, $7, $8, 'pending', $9, $10)
						ON CONFLICT (idempotency_key) DO NOTHING`,
						userID, cycleID, allocID, benArg, walArg,
						txType, item.DestinationLabel, item.AmountKobo, "alloc:"+allocID, provider,
					)
					if err != nil {
						return ProcessCycleResult{}, err
					}
				} else if !errors.Is(err, pgx.ErrNoRows) {
					return ProcessCycleResult{}, err
				}
			}
		}

		for _, sk := range preview.SkippedItems {
			var benArg, walArg pgtype.Text
			if sk.BeneficiaryID != "" {
				benArg = pgtype.Text{String: sk.BeneficiaryID, Valid: true}
			}
			if sk.SavingsWalletID != "" {
				walArg = pgtype.Text{String: sk.SavingsWalletID, Valid: true}
			}
			_, _ = tx.Exec(ctx, `
				INSERT INTO allocations (
					salary_cycle_id, user_id, allocation_rule_id, rule_name, destination_type,
					beneficiary_id, savings_wallet_id, rule_type, percentage_bps, amount_kobo, priority, status, skip_reason
				)
				VALUES ($1, $2, $3, $4, $5, NULLIF($6,'')::uuid, NULLIF($7,'')::uuid, $8, $9, $10, $11, 'skipped_insufficient_funds', $12)
				ON CONFLICT (salary_cycle_id, allocation_rule_id) DO NOTHING`,
				cycleID, userID, sk.RuleID, sk.RuleName, sk.DestinationType,
				benArg, walArg, sk.RuleType, sk.PercentageBPS, sk.AmountKobo, sk.Priority, sk.SkipReason,
			)
		}

		allocatedKobo = preview.TotalAllocatedKobo
		remainingKobo = preview.RemainingBalanceKobo
		if _, err := tx.Exec(ctx, `
			UPDATE salary_cycles
			SET status = 'processing', allocated_amount_kobo = $1, remaining_amount_kobo = $2,
			    failure_reason = '', updated_at = NOW()
			WHERE id = $3`,
			allocatedKobo, remainingKobo, cycleID,
		); err != nil {
			return ProcessCycleResult{}, err
		}
	} else {
		_, _ = tx.Exec(ctx, `UPDATE salary_cycles SET status = 'processing', failure_reason = '', updated_at = NOW() WHERE id = $1`, cycleID)
	}

	if err := tx.Commit(ctx); err != nil {
		return ProcessCycleResult{}, err
	}

	type txLeg struct {
		id, allocID, txType, destLabel, status, benID, walID, providerRef string
		amountKobo                                                        int64
		retryCount                                                        int
	}

	rows, err := s.db.Query(ctx, `
		SELECT id::text, COALESCE(allocation_id::text, ''), tx_type, destination_label, amount_kobo, status,
		       COALESCE(beneficiary_id::text, ''), COALESCE(savings_wallet_id::text, ''),
		       COALESCE(provider_reference, ''), retry_count
		FROM payment_transactions
		WHERE salary_cycle_id = $1 AND tx_type IN ('savings_transfer', 'beneficiary_transfer')
		ORDER BY created_at ASC`,
		cycleID,
	)
	if err != nil {
		return ProcessCycleResult{}, err
	}
	var legs []txLeg
	for rows.Next() {
		var l txLeg
		if err := rows.Scan(&l.id, &l.allocID, &l.txType, &l.destLabel, &l.amountKobo, &l.status, &l.benID, &l.walID, &l.providerRef, &l.retryCount); err != nil {
			rows.Close()
			return ProcessCycleResult{}, err
		}
		legs = append(legs, l)
	}
	rows.Close()

	failedCount := 0
	for _, leg := range legs {
		if leg.status == "successful" || leg.status == "reversed" {
			continue
		}
		if leg.txType == "savings_transfer" {
			if err := s.settleSavingsTransfer(ctx, leg.id, leg.allocID, userID, cycleID, leg.walID, leg.destLabel, leg.amountKobo); err != nil {
				s.logger.Warn("savings_transfer_failed", "txId", leg.id, "error", err)
			}
			continue
		}

		// Beneficiary transfer
		if (leg.status == "processing" || leg.status == "unknown" || leg.status == "reconciliation_required") && leg.providerRef != "" && s.gateway != nil {
			verified, vErr := s.gateway.VerifyTransfer(ctx, leg.providerRef)
			if vErr != nil {
				s.logger.Warn("verify_transfer_before_retry_error", "txId", leg.id, "error", vErr)
				continue
			}
			if verified.Status == "successful" {
				_ = s.SettleBeneficiaryTransferSuccess(ctx, leg.id, leg.allocID, userID, cycleID, leg.amountKobo, leg.destLabel, verified.Reference, verified.TransferCode)
				continue
			}
			if verified.Status != "failed" {
				continue
			}
			_ = s.MarkBeneficiaryTransferFailed(ctx, leg.id, leg.allocID, fallbackStr(verified.FailureReason, "Transfer failed during status verification"))
			leg.status = "failed"
		}

		var existingRef pgtype.Text
		var retryCount int
		claimErr := s.db.QueryRow(ctx, `
			UPDATE payment_transactions
			SET status = 'processing', updated_at = NOW()
			WHERE id = $1
			  AND (
				status IN ('pending', 'failed')
				OR (status = 'processing' AND updated_at < NOW() - INTERVAL '30 seconds')
			  )
			RETURNING provider_reference, retry_count`,
			leg.id,
		).Scan(&existingRef, &retryCount)
		if errors.Is(claimErr, pgx.ErrNoRows) {
			continue
		}
		if claimErr != nil {
			s.logger.Warn("claim_transfer_failed", "txId", leg.id, "error", claimErr)
			continue
		}

		if s.gateway == nil {
			failedCount++
			_ = s.MarkBeneficiaryTransferFailed(ctx, leg.id, leg.allocID, "Paystack transfer provider is not configured")
			continue
		}

		if existingRef.Valid && existingRef.String != "" && (leg.status == "processing" || leg.status == "pending" || leg.status == "unknown" || leg.status == "reconciliation_required") {
			verified, vErr := s.gateway.VerifyTransfer(ctx, existingRef.String)
			if vErr != nil {
				_ = s.MarkBeneficiaryTransferUnknown(ctx, leg.id, leg.allocID, vErr.Error())
				continue
			}
			if verified.Status == "successful" {
				_ = s.SettleBeneficiaryTransferSuccess(ctx, leg.id, leg.allocID, userID, cycleID, leg.amountKobo, leg.destLabel, verified.Reference, verified.TransferCode)
				continue
			}
			if verified.Status != "failed" {
				continue
			}
			_ = s.MarkBeneficiaryTransferFailed(ctx, leg.id, leg.allocID, fallbackStr(verified.FailureReason, "Transfer failed"))
			leg.status = "failed"
		}

		transferAttempted := false
		recipientCode, recErr := s.ensureTransferRecipient(ctx, userID, leg.benID)
		if recErr != nil {
			failedCount++
			_ = s.MarkBeneficiaryTransferFailed(ctx, leg.id, leg.allocID, recErr.Error())
			continue
		}

		transferRef := existingRef.String
		if !existingRef.Valid || transferRef == "" || leg.status == "failed" {
			compactID := strings.ReplaceAll(leg.id, "-", "")
			if len(compactID) > 18 {
				compactID = compactID[:18]
			}
			transferRef = fmt.Sprintf("ps_trf_%s_%d", compactID, retryCount+1)
		}

		_, _ = s.db.Exec(ctx, `
			UPDATE payment_transactions
			SET status = 'processing', provider_reference = $1, failure_reason = '', updated_at = NOW()
			WHERE id = $2`,
			transferRef, leg.id,
		)

		transferAttempted = true
		trRes, trErr := s.gateway.InitiateTransfer(ctx, paystack.InitiateTransferInput{
			AmountKobo:    leg.amountKobo,
			RecipientCode: recipientCode,
			Reference:     transferRef,
			Reason:        "PaySplit allocation: " + leg.destLabel,
		})
		if trErr != nil {
			if transferAttempted && paystack.IsUncertainError(trErr) {
				_ = s.MarkBeneficiaryTransferUnknown(ctx, leg.id, leg.allocID, trErr.Error())
			} else {
				failedCount++
				_ = s.MarkBeneficiaryTransferFailed(ctx, leg.id, leg.allocID, trErr.Error())
			}
			continue
		}

		switch trRes.Status {
		case "successful":
			_ = s.SettleBeneficiaryTransferSuccess(ctx, leg.id, leg.allocID, userID, cycleID, leg.amountKobo, leg.destLabel, trRes.Reference, trRes.TransferCode)
		case "failed":
			failedCount++
			_ = s.MarkBeneficiaryTransferFailed(ctx, leg.id, leg.allocID, fallbackStr(trRes.FailureReason, "Transfer declined by payment provider"))
		default:
			_, _ = s.db.Exec(ctx, `
				UPDATE payment_transactions
				SET status = $1, provider_transfer_code = $2, updated_at = NOW()
				WHERE id = $3`,
				trRes.Status, trRes.TransferCode, leg.id,
			)
			_, _ = s.db.Exec(ctx, `UPDATE allocations SET status = 'processing', updated_at = NOW() WHERE id = $1`, leg.allocID)
		}
	}

	finalStatus, total, successful, failed, pending, err := s.RecomputeCycleStatus(ctx, cycleID)
	if err != nil {
		return ProcessCycleResult{}, err
	}

	jobStatus := "failed"
	if finalStatus == "completed" || finalStatus == "partially_completed" {
		jobStatus = "completed"
	}
	_, _ = s.db.Exec(ctx, `
		UPDATE processing_jobs
		SET status = $1, locked_at = NULL, locked_by = '', updated_at = NOW()
		WHERE idempotency_key = $2`,
		jobStatus, "split_cycle:"+cycleID,
	)

	recon, err := ledger.ReconcileUserBalances(ctx, s.db, userID)
	if err != nil {
		return ProcessCycleResult{}, err
	}

	if userEmail != "" && s.notifier != nil {
		switch finalStatus {
		case "completed":
			_ = s.notifier.NotifyUser(ctx, notifications.NotifyInput{
				UserID:   userID,
				Email:    userEmail,
				Category: "split_completed",
				Title:    "Salary Split Completed",
				Message:  fmt.Sprintf("All allocations for your salary cycle (%s distributed, %s retained) have completed.", security.FormatNGNFromKobo(allocatedKobo), security.FormatNGNFromKobo(remainingKobo)),
			})
		case "partially_completed":
			_ = s.notifier.NotifyUser(ctx, notifications.NotifyInput{
				UserID:   userID,
				Email:    userEmail,
				Category: "split_partially_completed",
				Title:    "Salary Split Partially Completed",
				Message:  fmt.Sprintf("%d of %d allocations completed (%d failed, %d pending). You can safely retry failed transfers from Salary Cycles.", successful, total, failed, pending),
			})
		default:
			if failedCount > 0 || finalStatus == "failed" {
				_ = s.notifier.NotifyUser(ctx, notifications.NotifyInput{
					UserID:   userID,
					Email:    userEmail,
					Category: "transfer_failed",
					Title:    "Salary Split Transfer Attention Needed",
					Message:  "One or more beneficiary transfers could not be completed. Funds remain safely reserved in your ledger for retry or reversal.",
				})
			}
		}
	}

	return ProcessCycleResult{
		CycleID:          cycleID,
		CycleStatus:      finalStatus,
		AlreadyCompleted: false,
		AllocatedKobo:    allocatedKobo,
		RemainingKobo:    remainingKobo,
		Reconciliation:   recon,
	}, nil
}

func (s *Service) settleSavingsTransfer(ctx context.Context, txID, allocID, userID, cycleID, walletID, destLabel string, amountKobo int64) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM payment_transactions WHERE id = $1 FOR UPDATE`, txID).Scan(&status); err != nil {
		return err
	}
	if status == "successful" || status == "reversed" {
		return tx.Commit(ctx)
	}

	ledgerTxID, err := ledger.PostBalancedTransaction(ctx, tx, ledger.TxInput{
		UserID:        userID,
		SalaryCycleID: &cycleID,
		Reference:     "SAVINGS:" + txID,
		TxType:        "savings_allocation",
		Description:   "Savings allocation to " + destLabel,
		Entries: []ledger.AccountEntry{
			{AccountType: "savings", Direction: "debit", AmountKobo: amountKobo},
			{AccountType: "allocation_clearing", Direction: "credit", AmountKobo: amountKobo},
		},
	})
	if err != nil {
		return err
	}

	ref := "SAV_" + txID
	if len(txID) >= 12 {
		ref = "SAV_" + txID[:12]
	}
	if _, err := tx.Exec(ctx, `
		UPDATE payment_transactions
		SET status = 'successful', provider_reference = $1, ledger_transaction_id = $2, updated_at = NOW()
		WHERE id = $3`,
		ref, ledgerTxID, txID,
	); err != nil {
		return err
	}
	if walletID != "" {
		if _, err := tx.Exec(ctx, `
			UPDATE savings_wallets SET balance_kobo = balance_kobo + $1, updated_at = NOW()
			WHERE id = $2 AND user_id = $3`,
			amountKobo, walletID, userID,
		); err != nil {
			return err
		}
	}
	if allocID != "" {
		if _, err := tx.Exec(ctx, `UPDATE allocations SET status = 'completed', updated_at = NOW() WHERE id = $1`, allocID); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Service) ensureTransferRecipient(ctx context.Context, userID, beneficiaryID string) (string, error) {
	var name, accountNumber, bankCode, bankName string
	var recipientCode pgtype.Text
	err := s.db.QueryRow(ctx, `
		SELECT b.name, b.account_number, b.bank_code, b.bank_name, tr.recipient_code
		FROM beneficiaries b
		LEFT JOIN transfer_recipients tr ON tr.id = b.transfer_recipient_id
		WHERE b.id = $1 AND b.user_id = $2`,
		beneficiaryID, userID,
	).Scan(&name, &accountNumber, &bankCode, &bankName, &recipientCode)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", &ValidationError{Message: "Beneficiary no longer exists."}
	}
	if err != nil {
		return "", err
	}
	if recipientCode.Valid && recipientCode.String != "" {
		return recipientCode.String, nil
	}

	created, err := s.gateway.CreateTransferRecipient(ctx, paystack.TransferRecipientInput{
		Name:          name,
		AccountNumber: accountNumber,
		BankCode:      bankCode,
	})
	if err != nil {
		return "", err
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return created.RecipientCode, nil
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var trID string
	if err := tx.QueryRow(ctx, `
		INSERT INTO transfer_recipients (
			user_id, provider, recipient_code, account_name, account_number, bank_code, bank_name
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7)
		ON CONFLICT (user_id, provider, account_number, bank_code)
		DO UPDATE SET recipient_code = EXCLUDED.recipient_code
		RETURNING id::text`,
		userID, s.providerName, created.RecipientCode, created.AccountName, accountNumber, bankCode, fallbackStr(created.BankName, bankName),
	).Scan(&trID); err == nil {
		_, _ = tx.Exec(ctx, `UPDATE beneficiaries SET transfer_recipient_id = $1, updated_at = NOW() WHERE id = $2`, trID, beneficiaryID)
	}
	_ = tx.Commit(ctx)
	return created.RecipientCode, nil
}

func (s *Service) SettleBeneficiaryTransferSuccess(ctx context.Context, txID, allocID, userID, cycleID string, amountKobo int64, destLabel, providerRef, transferCode string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM payment_transactions WHERE id = $1 FOR UPDATE`, txID).Scan(&status); err != nil {
		return err
	}
	if status == "successful" || status == "reversed" {
		return tx.Commit(ctx)
	}

	ledgerTxID, err := ledger.PostBalancedTransaction(ctx, tx, ledger.TxInput{
		UserID:        userID,
		SalaryCycleID: &cycleID,
		Reference:     "DISB:" + txID,
		TxType:        "beneficiary_disbursement",
		Description:   "Beneficiary transfer to " + destLabel,
		Entries: []ledger.AccountEntry{
			{AccountType: "external_disbursement", Direction: "debit", AmountKobo: amountKobo},
			{AccountType: "allocation_clearing", Direction: "credit", AmountKobo: amountKobo},
		},
	})
	if err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `
		UPDATE payment_transactions
		SET status = 'successful', provider_reference = $1, provider_transfer_code = $2,
		    failure_reason = '', ledger_transaction_id = $3, updated_at = NOW()
		WHERE id = $4`,
		providerRef, transferCode, ledgerTxID, txID,
	); err != nil {
		return err
	}
	if allocID != "" {
		_, _ = tx.Exec(ctx, `UPDATE allocations SET status = 'completed', updated_at = NOW() WHERE id = $1`, allocID)
	}
	return tx.Commit(ctx)
}

func (s *Service) MarkBeneficiaryTransferFailed(ctx context.Context, txID, allocID, reason string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	_, _ = tx.Exec(ctx, `
		UPDATE payment_transactions
		SET status = 'failed', failure_reason = $1, retry_count = retry_count + 1, updated_at = NOW()
		WHERE id = $2 AND status NOT IN ('successful', 'reversed')`,
		reason, txID,
	)
	if allocID != "" {
		_, _ = tx.Exec(ctx, `
			UPDATE allocations SET status = 'failed', updated_at = NOW()
			WHERE id = $1 AND status NOT IN ('completed', 'reversed')`,
			allocID,
		)
	}
	return tx.Commit(ctx)
}

func (s *Service) MarkBeneficiaryTransferUnknown(ctx context.Context, txID, allocID, reason string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	_, _ = tx.Exec(ctx, `
		UPDATE payment_transactions
		SET status = 'unknown', failure_reason = $1, updated_at = NOW()
		WHERE id = $2 AND status NOT IN ('successful', 'failed', 'reversed')`,
		reason, txID,
	)
	if allocID != "" {
		_, _ = tx.Exec(ctx, `
			UPDATE allocations SET status = 'processing', updated_at = NOW()
			WHERE id = $1 AND status NOT IN ('completed', 'failed', 'reversed')`,
			allocID,
		)
	}
	return tx.Commit(ctx)
}

func (s *Service) RecomputeCycleStatus(ctx context.Context, cycleID string) (cycleStatus string, total, successful, failed, pending int, err error) {
	return recomputeCycleStatusWith(ctx, s.db, cycleID)
}

func recomputeCycleStatusWith(ctx context.Context, q ledger.QueryRunner, cycleID string) (cycleStatus string, total, successful, failed, pending int, err error) {
	var reversed int
	err = q.QueryRow(ctx, `
		SELECT
			COUNT(*)::int,
			COUNT(*) FILTER (WHERE status = 'successful')::int,
			COUNT(*) FILTER (WHERE status = 'reversed')::int,
			COUNT(*) FILTER (WHERE status = 'failed')::int,
			COUNT(*) FILTER (WHERE status IN ('pending', 'processing', 'unknown', 'reconciliation_required'))::int
		FROM payment_transactions
		WHERE salary_cycle_id = $1 AND tx_type IN ('savings_transfer', 'beneficiary_transfer')`,
		cycleID,
	).Scan(&total, &successful, &reversed, &failed, &pending)
	if err != nil {
		return "", 0, 0, 0, 0, err
	}
	settled := successful + reversed
	cycleStatus = "completed"
	switch {
	case total == 0 || settled == total:
		cycleStatus = "completed"
	case pending > 0:
		if settled > 0 {
			cycleStatus = "partially_completed"
		} else {
			cycleStatus = "processing"
		}
	case failed > 0 && settled > 0:
		cycleStatus = "partially_completed"
	case failed > 0 && settled == 0:
		cycleStatus = "failed"
	}

	_, err = q.Exec(ctx, `
		UPDATE salary_cycles
		SET status = $1,
		    processed_at = CASE WHEN $1 = 'completed' THEN COALESCE(processed_at, NOW()) ELSE processed_at END,
		    updated_at = NOW()
		WHERE id = $2`,
		cycleStatus, cycleID,
	)
	return cycleStatus, total, successful, failed, pending, err
}

func (s *Service) ReverseFailedTransferToCollection(ctx context.Context, txID, userID string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var allocID, cycleID pgtype.Text
	var amountKobo int64
	var status, destLabel string
	err = tx.QueryRow(ctx, `
		SELECT COALESCE(allocation_id::text, ''), COALESCE(salary_cycle_id::text, ''), amount_kobo, status, destination_label
		FROM payment_transactions
		WHERE id = $1 AND user_id = $2
		FOR UPDATE`,
		txID, userID,
	).Scan(&allocID, &cycleID, &amountKobo, &status, &destLabel)
	if errors.Is(err, pgx.ErrNoRows) {
		return &ValidationError{Message: "Transaction not found."}
	}
	if err != nil {
		return err
	}
	if status != "failed" {
		return &ConflictError{Message: "Only failed transactions can be reversed back to collection balance.", Code: "NOT_REVERSIBLE"}
	}

	var cyclePtr *string
	if cycleID.Valid && cycleID.String != "" {
		v := cycleID.String
		cyclePtr = &v
	}
	if _, err := ledger.PostBalancedTransaction(ctx, tx, ledger.TxInput{
		UserID:        userID,
		SalaryCycleID: cyclePtr,
		Reference:     "REV:" + txID,
		TxType:        "reversal",
		Description:   "Reversal of failed transfer to " + destLabel,
		Entries: []ledger.AccountEntry{
			{AccountType: "collection", Direction: "debit", AmountKobo: amountKobo},
			{AccountType: "allocation_clearing", Direction: "credit", AmountKobo: amountKobo},
		},
	}); err != nil {
		return err
	}

	if _, err := tx.Exec(ctx, `UPDATE payment_transactions SET status = 'reversed', updated_at = NOW() WHERE id = $1`, txID); err != nil {
		return err
	}
	if allocID.Valid && allocID.String != "" {
		_, _ = tx.Exec(ctx, `UPDATE allocations SET status = 'reversed', updated_at = NOW() WHERE id = $1`, allocID.String)
	}
	if cyclePtr != nil {
		_, _ = tx.Exec(ctx, `
			UPDATE salary_cycles
			SET allocated_amount_kobo = GREATEST(0, allocated_amount_kobo - $1),
			    remaining_amount_kobo = remaining_amount_kobo + $1,
			    updated_at = NOW()
			WHERE id = $2`,
			amountKobo, *cyclePtr,
		)
		if _, _, _, _, _, err := recomputeCycleStatusWith(ctx, tx, *cyclePtr); err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Service) WithdrawFromWalletToCollection(ctx context.Context, userID, walletID string, amountKobo int64, idempKey string) (WithdrawResult, error) {
	if amountKobo <= 0 {
		return WithdrawResult{}, &ValidationError{Message: "Withdrawal amount must be a positive integer in kobo."}
	}

	var kycStatus string
	if err := s.db.QueryRow(ctx, `SELECT status FROM kyc_records WHERE user_id = $1`, userID).Scan(&kycStatus); err != nil {
		kycStatus = "unverified"
	}
	if kycStatus != "verified" {
		meta, _ := json.Marshal(map[string]any{"kycStatus": kycStatus, "amountKobo": amountKobo})
		_, _ = s.db.Exec(ctx, `
			INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
			VALUES ($1, 'user', 'wallet_withdrawal_blocked_kyc', 'savings_wallet', $2, $3::jsonb)`,
			userID, walletID, string(meta),
		)
		return WithdrawResult{}, &KYCBlockedError{
			KYCStatus: kycStatus,
			Message:   fmt.Sprintf("Wallet movement blocked: KYC verification is required (current status: %s).", kycStatus),
		}
	}

	tx, err := s.db.Begin(ctx)
	if err != nil {
		return WithdrawResult{}, err
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	trimmedKey := strings.TrimSpace(idempKey)
	resolvedKey := ""
	if trimmedKey != "" {
		resolvedKey = fmt.Sprintf("wdr:%s:%s", userID, trimmedKey)
		var existingTxID string
		err := tx.QueryRow(ctx, `
			SELECT id::text FROM payment_transactions WHERE idempotency_key = $1 AND user_id = $2`,
			resolvedKey, userID,
		).Scan(&existingTxID)
		if err == nil {
			var w WalletSummary
			if err := tx.QueryRow(ctx, `
				SELECT id::text, name, category, target_kobo, balance_kobo, status
				FROM savings_wallets WHERE id = $1 AND user_id = $2`,
				walletID, userID,
			).Scan(&w.ID, &w.Name, &w.Category, &w.TargetKobo, &w.BalanceKobo, &w.Status); err != nil {
				return WithdrawResult{}, &ValidationError{Message: "Wallet not found."}
			}
			recon, err := ledger.ReconcileUserBalances(ctx, tx, userID)
			if err != nil {
				return WithdrawResult{}, err
			}
			_ = tx.Commit(ctx)
			return WithdrawResult{
				Wallet:         w,
				TransactionID:  existingTxID,
				FeeKobo:        0,
				NetAmountKobo:  amountKobo,
				Duplicate:      true,
				Reconciliation: recon,
			}, nil
		}
	}

	var w WalletSummary
	err = tx.QueryRow(ctx, `
		SELECT id::text, name, category, target_kobo, balance_kobo, status
		FROM savings_wallets WHERE id = $1 AND user_id = $2 FOR UPDATE`,
		walletID, userID,
	).Scan(&w.ID, &w.Name, &w.Category, &w.TargetKobo, &w.BalanceKobo, &w.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return WithdrawResult{}, &ValidationError{Message: "Wallet not found."}
	}
	if err != nil {
		return WithdrawResult{}, err
	}
	if w.BalanceKobo < amountKobo {
		return WithdrawResult{}, &ValidationError{
			Message: fmt.Sprintf("Insufficient wallet balance (%s) for withdrawal of %s.", security.FormatNGNFromKobo(w.BalanceKobo), security.FormatNGNFromKobo(amountKobo)),
		}
	}

	compactWallet := strings.ReplaceAll(walletID, "-", "")
	if len(compactWallet) > 8 {
		compactWallet = compactWallet[:8]
	}
	txRef := fmt.Sprintf("WDR_%s_%s", compactWallet, security.GenerateRandomToken(4))
	if resolvedKey == "" {
		resolvedKey = "wdr:" + txRef
	}

	ledgerTxID, err := ledger.PostBalancedTransaction(ctx, tx, ledger.TxInput{
		UserID:        userID,
		SalaryCycleID: nil,
		Reference:     "WALLET_WDR:" + txRef,
		TxType:        "wallet_withdrawal",
		Description:   fmt.Sprintf("Transfer from wallet %q back to salary collection account", w.Name),
		Entries: []ledger.AccountEntry{
			{AccountType: "collection", Direction: "debit", AmountKobo: amountKobo},
			{AccountType: "savings", Direction: "credit", AmountKobo: amountKobo},
		},
	})
	if err != nil {
		return WithdrawResult{}, err
	}

	if err := tx.QueryRow(ctx, `
		UPDATE savings_wallets SET balance_kobo = balance_kobo - $1, updated_at = NOW()
		WHERE id = $2
		RETURNING id::text, name, category, target_kobo, balance_kobo, status`,
		amountKobo, walletID,
	).Scan(&w.ID, &w.Name, &w.Category, &w.TargetKobo, &w.BalanceKobo, &w.Status); err != nil {
		return WithdrawResult{}, err
	}

	var ptID string
	if err := tx.QueryRow(ctx, `
		INSERT INTO payment_transactions (
			user_id, savings_wallet_id, tx_type, destination_label, amount_kobo,
			status, idempotency_key, provider, provider_reference, ledger_transaction_id
		)
		VALUES ($1, $2, 'wallet_withdrawal', $3, $4, 'successful', $5, 'internal_ledger', $6, $7)
		RETURNING id::text`,
		userID, walletID, fmt.Sprintf("Salary Collection Account (from %s)", w.Name),
		amountKobo, resolvedKey, txRef, ledgerTxID,
	).Scan(&ptID); err != nil {
		return WithdrawResult{}, err
	}

	auditMeta, _ := json.Marshal(map[string]any{"amountKobo": amountKobo, "transactionId": ptID})
	_, _ = tx.Exec(ctx, `
		INSERT INTO audit_logs (user_id, actor_type, action, resource_type, resource_id, metadata)
		VALUES ($1, 'user', 'wallet_withdrawal', 'savings_wallet', $2, $3::jsonb)`,
		userID, walletID, string(auditMeta),
	)

	recon, err := ledger.ReconcileUserBalances(ctx, tx, userID)
	if err != nil {
		return WithdrawResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return WithdrawResult{}, err
	}

	return WithdrawResult{
		Wallet:         w,
		TransactionID:  ptID,
		FeeKobo:        0,
		NetAmountKobo:  amountKobo,
		Reconciliation: recon,
	}, nil
}

func (s *Service) EnqueueHeldSalaryCycles(ctx context.Context, userID string) error {
	rows, err := s.db.Query(ctx, `
		SELECT id::text FROM salary_cycles
		WHERE user_id = $1 AND status = 'received'`,
		userID,
	)
	if err != nil {
		return err
	}
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err == nil {
			ids = append(ids, id)
		}
	}
	rows.Close()

	for _, id := range ids {
		payload, _ := json.Marshal(map[string]string{"salaryCycleId": id, "userId": userID})
		_, _ = s.db.Exec(ctx, `
			INSERT INTO processing_jobs (job_type, idempotency_key, payload, status, next_run_at)
			VALUES ('split_salary_cycle', $1, $2::jsonb, 'pending', NOW())
			ON CONFLICT (idempotency_key) DO UPDATE SET
				status = CASE WHEN processing_jobs.status = 'completed' THEN 'completed' ELSE 'pending' END,
				next_run_at = NOW(),
				updated_at = NOW()`,
			"split_cycle:"+id, string(payload),
		)
	}
	return nil
}

func fallbackStr(val, fb string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed != "" {
		return trimmed
	}
	return fb
}
