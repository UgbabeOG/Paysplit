package ledger

import (
	"context"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type Entry struct {
	FinancialAccountID string
	Direction          string
	AmountKobo         int64
}

type AccountEntry struct {
	AccountType string
	Direction   string
	AmountKobo  int64
}

type TxInput struct {
	UserID        string
	SalaryCycleID *string
	Reference     string
	TxType        string
	Description   string
	Entries       []AccountEntry
}

type ReconciliationSummary struct {
	CollectionKobo           int64 `json:"collectionKobo"`
	SavingsKobo              int64 `json:"savingsKobo"`
	AllocationClearingKobo   int64 `json:"allocationClearingKobo"`
	ExternalDisbursementKobo int64 `json:"externalDisbursementKobo"`
	ExternalFundingKobo      int64 `json:"externalFundingKobo"`
	EquationBalanced         bool  `json:"equationBalanced"`
	EntriesBalanced          bool  `json:"entriesBalanced"`
	ProjectionsMatchLedger   bool  `json:"projectionsMatchLedger"`
}

var (
	ErrImbalance         = errors.New("ledger imbalance")
	ErrInsufficientFunds = errors.New("insufficient funds")
)

var allAccountTypes = []string{
	"collection",
	"savings",
	"allocation_clearing",
	"external_disbursement",
	"external_funding",
}

type QueryRunner interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
	Query(context.Context, string, ...any) (pgx.Rows, error)
	QueryRow(context.Context, string, ...any) pgx.Row
}

func IsCreditNormal(accountType string) bool {
	return accountType == "external_funding"
}

func ComputeBalanceDelta(accountType, direction string, amountKobo int64) int64 {
	if IsCreditNormal(accountType) {
		if direction == "credit" {
			return amountKobo
		}
		return -amountKobo
	}
	if direction == "debit" {
		return amountKobo
	}
	return -amountKobo
}

func Validate(entries []Entry) error {
	if len(entries) < 2 {
		return errors.New("a ledger transaction requires at least two entries")
	}
	var debits, credits int64
	for _, entry := range entries {
		if entry.FinancialAccountID == "" {
			return errors.New("ledger entry account is required")
		}
		if entry.Direction != "debit" && entry.Direction != "credit" {
			return errors.New("ledger entry direction must be debit or credit")
		}
		if entry.AmountKobo <= 0 {
			return errors.New("ledger entry amount must be positive")
		}
		switch entry.Direction {
		case "debit":
			if debits > 0 && entry.AmountKobo > int64(^uint64(0)>>1)-debits {
				return errors.New("debit kobo total overflow")
			}
			debits += entry.AmountKobo
		case "credit":
			if credits > 0 && entry.AmountKobo > int64(^uint64(0)>>1)-credits {
				return errors.New("credit kobo total overflow")
			}
			credits += entry.AmountKobo
		}
	}
	if debits != credits {
		return fmt.Errorf("ledger is unbalanced: debits=%d credits=%d", debits, credits)
	}
	return nil
}

func EnsureUserFinancialAccounts(ctx context.Context, q QueryRunner, userID string) (map[string]string, error) {
	for _, acctType := range allAccountTypes {
		if _, err := q.Exec(ctx, `
			INSERT INTO financial_accounts (user_id, account_type, currency, balance_kobo)
			VALUES ($1, $2, 'NGN', 0)
			ON CONFLICT (user_id, account_type, currency) DO NOTHING`,
			userID, acctType,
		); err != nil {
			return nil, fmt.Errorf("ensure financial account %s: %w", acctType, err)
		}
	}
	rows, err := q.Query(ctx, `
		SELECT id::text, account_type
		FROM financial_accounts
		WHERE user_id = $1 AND currency = 'NGN'`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]string, len(allAccountTypes))
	for rows.Next() {
		var id, acctType string
		if err := rows.Scan(&id, &acctType); err != nil {
			return nil, err
		}
		result[acctType] = id
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

func PostBalancedTransaction(ctx context.Context, q QueryRunner, input TxInput) (string, error) {
	if len(input.Entries) < 2 {
		return "", fmt.Errorf("%w: requires at least two entries", ErrImbalance)
	}
	accountMap, err := EnsureUserFinancialAccounts(ctx, q, input.UserID)
	if err != nil {
		return "", err
	}

	resolved := make([]Entry, 0, len(input.Entries))
	for _, e := range input.Entries {
		id := accountMap[e.AccountType]
		if id == "" {
			return "", fmt.Errorf("financial account %s not initialized", e.AccountType)
		}
		resolved = append(resolved, Entry{
			FinancialAccountID: id,
			Direction:          e.Direction,
			AmountKobo:         e.AmountKobo,
		})
	}
	if err := Validate(resolved); err != nil {
		return "", fmt.Errorf("%w: %v", ErrImbalance, err)
	}

	var ledgerTxID string
	err = q.QueryRow(ctx, `
		INSERT INTO ledger_transactions (user_id, salary_cycle_id, reference, tx_type, description, status)
		VALUES ($1, $2, $3, $4, $5, 'posted')
		RETURNING id::text`,
		input.UserID, input.SalaryCycleID, input.Reference, input.TxType, input.Description,
	).Scan(&ledgerTxID)
	if err != nil {
		return "", err
	}

	for _, e := range input.Entries {
		accountID := accountMap[e.AccountType]
		delta := ComputeBalanceDelta(e.AccountType, e.Direction, e.AmountKobo)
		if !IsCreditNormal(e.AccountType) && delta < 0 {
			var currentBal int64
			if err := q.QueryRow(ctx, `SELECT balance_kobo FROM financial_accounts WHERE id = $1 FOR UPDATE`, accountID).
				Scan(&currentBal); err != nil {
				return "", err
			}
			if currentBal+delta < 0 {
				return "", fmt.Errorf("%w: available=%d required=%d on %s", ErrInsufficientFunds, currentBal, -delta, e.AccountType)
			}
		}

		if _, err := q.Exec(ctx, `
			INSERT INTO ledger_entries (ledger_transaction_id, financial_account_id, direction, amount_kobo)
			VALUES ($1, $2, $3, $4)`,
			ledgerTxID, accountID, e.Direction, e.AmountKobo,
		); err != nil {
			return "", err
		}

		if _, err := q.Exec(ctx, `
			UPDATE financial_accounts
			SET balance_kobo = balance_kobo + $1, updated_at = NOW()
			WHERE id = $2`,
			delta, accountID,
		); err != nil {
			return "", err
		}
	}

	return ledgerTxID, nil
}

func ReconcileUserBalances(ctx context.Context, q QueryRunner, userID string) (ReconciliationSummary, error) {
	if _, err := EnsureUserFinancialAccounts(ctx, q, userID); err != nil {
		return ReconciliationSummary{}, err
	}

	projected := make(map[string]int64, len(allAccountTypes))
	acctRows, err := q.Query(ctx, `
		SELECT account_type, balance_kobo
		FROM financial_accounts
		WHERE user_id = $1 AND currency = 'NGN'`,
		userID,
	)
	if err != nil {
		return ReconciliationSummary{}, err
	}
	for acctRows.Next() {
		var acctType string
		var bal int64
		if err := acctRows.Scan(&acctType, &bal); err != nil {
			acctRows.Close()
			return ReconciliationSummary{}, err
		}
		projected[acctType] = bal
	}
	acctRows.Close()
	if err := acctRows.Err(); err != nil {
		return ReconciliationSummary{}, err
	}

	derivedRows, err := q.Query(ctx, `
		SELECT
			fa.account_type,
			COALESCE(SUM(CASE WHEN le.direction = 'debit' THEN le.amount_kobo ELSE 0 END), 0)::bigint,
			COALESCE(SUM(CASE WHEN le.direction = 'credit' THEN le.amount_kobo ELSE 0 END), 0)::bigint
		FROM financial_accounts fa
		LEFT JOIN ledger_entries le ON le.financial_account_id = fa.id
		WHERE fa.user_id = $1 AND fa.currency = 'NGN'
		GROUP BY fa.account_type`,
		userID,
	)
	if err != nil {
		return ReconciliationSummary{}, err
	}
	derived := make(map[string]int64, len(allAccountTypes))
	var totalDebits, totalCredits int64
	for derivedRows.Next() {
		var acctType string
		var deb, cred int64
		if err := derivedRows.Scan(&acctType, &deb, &cred); err != nil {
			derivedRows.Close()
			return ReconciliationSummary{}, err
		}
		totalDebits += deb
		totalCredits += cred
		if IsCreditNormal(acctType) {
			derived[acctType] = cred - deb
		} else {
			derived[acctType] = deb - cred
		}
	}
	derivedRows.Close()
	if err := derivedRows.Err(); err != nil {
		return ReconciliationSummary{}, err
	}

	var totalWalletKobo int64
	var walletCount int64
	if err := q.QueryRow(ctx, `
		SELECT COALESCE(SUM(balance_kobo), 0)::bigint, COUNT(*)
		FROM savings_wallets WHERE user_id = $1`,
		userID,
	).Scan(&totalWalletKobo, &walletCount); err != nil {
		return ReconciliationSummary{}, err
	}

	projectionsMatch := true
	for _, acctType := range allAccountTypes {
		if projected[acctType] != derived[acctType] {
			projectionsMatch = false
		}
	}
	if walletCount > 0 && totalWalletKobo != derived["savings"] {
		projectionsMatch = false
	}

	leftSide := derived["collection"] + derived["savings"] + derived["allocation_clearing"] + derived["external_disbursement"]

	return ReconciliationSummary{
		CollectionKobo:           derived["collection"],
		SavingsKobo:              derived["savings"],
		AllocationClearingKobo:   derived["allocation_clearing"],
		ExternalDisbursementKobo: derived["external_disbursement"],
		ExternalFundingKobo:      derived["external_funding"],
		EquationBalanced:         leftSide == derived["external_funding"],
		EntriesBalanced:          totalDebits == totalCredits,
		ProjectionsMatchLedger:   projectionsMatch,
	}, nil
}
