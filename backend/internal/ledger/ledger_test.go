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
