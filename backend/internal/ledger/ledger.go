package ledger

import (
	"errors"
	"fmt"
)

type Entry struct {
	FinancialAccountID string
	Direction          string
	AmountKobo         int64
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
