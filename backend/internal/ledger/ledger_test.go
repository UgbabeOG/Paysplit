package ledger

import (
	"math"
	"strings"
	"testing"
)

func TestLedgerValidation(t *testing.T) {
	valid := []Entry{
		{FinancialAccountID: "collection", Direction: "debit", AmountKobo: 60000},
		{FinancialAccountID: "clearing", Direction: "credit", AmountKobo: 60000},
	}
	if err := Validate(valid); err != nil {
		t.Fatalf("Validate(valid) = %v", err)
	}
	unbalanced := []Entry{
		{FinancialAccountID: "collection", Direction: "debit", AmountKobo: 60000},
		{FinancialAccountID: "clearing", Direction: "credit", AmountKobo: 50000},
	}
	if err := Validate(unbalanced); err == nil {
		t.Fatal("unbalanced ledger was accepted")
	}
	overflow := []Entry{
		{FinancialAccountID: "collection", Direction: "debit", AmountKobo: math.MaxInt64},
		{FinancialAccountID: "other", Direction: "debit", AmountKobo: 1},
		{FinancialAccountID: "clearing", Direction: "credit", AmountKobo: math.MaxInt64},
	}
	if err := Validate(overflow); err == nil || !strings.Contains(err.Error(), "overflow") && !strings.Contains(err.Error(), "unbalanced") {
		t.Fatalf("Validate(overflow) = %v, want overflow or unbalanced rejection", err)
	}
}

func TestLedgerAccountingEquationInvariants(t *testing.T) {
	balances := map[string]int64{}
	apply := func(entries []AccountEntry) {
		for _, e := range entries {
			balances[e.AccountType] += ComputeBalanceDelta(e.AccountType, e.Direction, e.AmountKobo)
		}
	}

	// 1. Salary inflow of 500,000 NGN (50_000_000 kobo)
	apply([]AccountEntry{
		{AccountType: "collection", Direction: "debit", AmountKobo: 50_000_000},
		{AccountType: "external_funding", Direction: "credit", AmountKobo: 50_000_000},
	})
	// 2. Reserve 300,000 NGN
	apply([]AccountEntry{
		{AccountType: "allocation_clearing", Direction: "debit", AmountKobo: 30_000_000},
		{AccountType: "collection", Direction: "credit", AmountKobo: 30_000_000},
	})
	// 3. Savings 100,000 NGN
	apply([]AccountEntry{
		{AccountType: "savings", Direction: "debit", AmountKobo: 10_000_000},
		{AccountType: "allocation_clearing", Direction: "credit", AmountKobo: 10_000_000},
	})
	// 4. Beneficiary transfer 200,000 NGN
	apply([]AccountEntry{
		{AccountType: "external_disbursement", Direction: "debit", AmountKobo: 20_000_000},
		{AccountType: "allocation_clearing", Direction: "credit", AmountKobo: 20_000_000},
	})
	// 5. Wallet-to-salary movement 25,000 NGN
	apply([]AccountEntry{
		{AccountType: "collection", Direction: "debit", AmountKobo: 2_500_000},
		{AccountType: "savings", Direction: "credit", AmountKobo: 2_500_000},
	})

	lhs := balances["collection"] + balances["savings"] + balances["allocation_clearing"] + balances["external_disbursement"]
	if lhs != balances["external_funding"] {
		t.Fatalf("equation unbalanced: lhs=%d external_funding=%d balances=%v", lhs, balances["external_funding"], balances)
	}
	if balances["collection"] != 22_500_000 || balances["savings"] != 7_500_000 || balances["allocation_clearing"] != 0 || balances["external_disbursement"] != 20_000_000 {
		t.Fatalf("unexpected intermediate balances: %v", balances)
	}
}
