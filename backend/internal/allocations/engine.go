package allocations

import (
	"fmt"
	"sort"
	"strings"
)

const (
	Fixed       = "fixed"
	Percentage  = "percentage"
	Beneficiary = "beneficiary"
	Savings     = "savings"
)

type Rule struct {
	ID                string
	Name              string
	DestinationType   string
	BeneficiaryID     string
	SavingsWalletID   string
	DestinationLabel  string
	RuleType          string
	FixedAmountKobo   int64
	PercentageBPS     int64
	Priority          int
	CreatedAt         string
	Active            bool
	DestinationActive bool
}

type Item struct {
	RuleID           string `json:"ruleId"`
	RuleName         string `json:"ruleName"`
	DestinationType  string `json:"destinationType"`
	BeneficiaryID    string `json:"beneficiaryId,omitempty"`
	SavingsWalletID  string `json:"savingsWalletId,omitempty"`
	DestinationLabel string `json:"destinationLabel"`
	RuleType         string `json:"ruleType"`
	PercentageBPS    *int64 `json:"percentageBps"`
	AmountKobo       int64  `json:"amountKobo"`
	Priority         int    `json:"priority"`
	Status           string `json:"status"`
	SkipReason       string `json:"skipReason,omitempty"`
}

type Preview struct {
	GrossSalaryKobo          int64    `json:"grossSalaryKobo"`
	TotalAllocatedKobo       int64    `json:"totalAllocatedKobo"`
	RemainingBalanceKobo     int64    `json:"remainingBalanceKobo"`
	TotalPercentageBPS       int64    `json:"totalPercentageBps"`
	ActiveRuleCount          int      `json:"activeRuleCount"`
	SkippedInactiveCount     int      `json:"skippedInactiveCount"`
	SkippedInsufficientFunds int      `json:"skippedInsufficientFundsCount"`
	RoundingStrategy         string   `json:"roundingStrategy"`
	IsValid                  bool     `json:"isValid"`
	ValidationErrors         []string `json:"validationErrors"`
	Items                    []Item   `json:"items"`
	SkippedItems             []Item   `json:"skippedItems"`
}

func Calculate(grossKobo int64, rules []Rule) Preview {
	result := Preview{
		GrossSalaryKobo:  max(grossKobo, 0),
		RoundingStrategy: "floor_integer_kobo",
		IsValid:          true,
		ValidationErrors: []string{},
		Items:            []Item{},
		SkippedItems:     []Item{},
	}

	if grossKobo <= 0 {
		result.IsValid = false
		result.ValidationErrors = append(result.ValidationErrors, "Incoming salary amount must be a positive integer in kobo.")
	}
	if len(rules) > 1000 {
		result.IsValid = false
		result.ValidationErrors = append(result.ValidationErrors, "At most 1000 allocation rules may be evaluated at once.")
		return result
	}

	active := make([]Rule, 0, len(rules))
	for _, rule := range rules {
		if rule.Active && rule.DestinationActive {
			active = append(active, rule)
		}
	}
	result.ActiveRuleCount = len(active)
	result.SkippedInactiveCount = len(rules) - len(active)
	sort.Slice(active, func(i, j int) bool {
		if active[i].Priority != active[j].Priority {
			return active[i].Priority < active[j].Priority
		}
		if active[i].CreatedAt != active[j].CreatedAt {
			return active[i].CreatedAt < active[j].CreatedAt
		}
		return active[i].ID < active[j].ID
	})

	available := int64(0)
	if grossKobo > 0 {
		available = grossKobo
	}
	for _, rule := range active {
		if rule.DestinationType == Beneficiary && rule.BeneficiaryID == "" {
			result.addError(fmt.Sprintf("Rule %q is missing a target beneficiary.", rule.Name))
			continue
		}
		if rule.DestinationType == Savings && rule.SavingsWalletID == "" {
			result.addError(fmt.Sprintf("Rule %q is missing a target savings wallet.", rule.Name))
			continue
		}
		if rule.DestinationType != Beneficiary && rule.DestinationType != Savings {
			result.addError(fmt.Sprintf("Rule %q has an unsupported destination type.", rule.Name))
			continue
		}

		var amount int64
		switch rule.RuleType {
		case Fixed:
			if rule.FixedAmountKobo <= 0 {
				result.addError(fmt.Sprintf("Fixed rule %q must specify a positive integer kobo amount.", rule.Name))
				continue
			}
			amount = rule.FixedAmountKobo
		case Percentage:
			if rule.PercentageBPS <= 0 || rule.PercentageBPS > 10_000 {
				result.addError(fmt.Sprintf("Percentage rule %q must be between 1 and 10000 basis points.", rule.Name))
				continue
			}
			result.TotalPercentageBPS += rule.PercentageBPS
			if grossKobo > 0 {
				amount = percentageAmount(grossKobo, rule.PercentageBPS)
			}
		default:
			result.addError(fmt.Sprintf("Rule %q has an unsupported rule type.", rule.Name))
			continue
		}

		if amount <= 0 {
			result.addError(fmt.Sprintf("Rule %q resolves to 0 kobo for this salary amount.", rule.Name))
			continue
		}
		item := Item{
			RuleID: rule.ID, RuleName: rule.Name, DestinationType: rule.DestinationType,
			BeneficiaryID: rule.BeneficiaryID, SavingsWalletID: rule.SavingsWalletID,
			DestinationLabel: rule.DestinationLabel, RuleType: rule.RuleType,
			Priority: rule.Priority, AmountKobo: amount, Status: "funded",
		}
		if rule.RuleType == Percentage {
			percentageBPS := rule.PercentageBPS
			item.PercentageBPS = &percentageBPS
		}
		if grossKobo > 0 && amount > available {
			item.Status = "skipped_insufficient_funds"
			item.SkipReason = fmt.Sprintf("Required %d kobo exceeds remaining %d kobo.", amount, available)
			result.SkippedItems = append(result.SkippedItems, item)
			result.SkippedInsufficientFunds++
			continue
		}
		available -= amount
		result.TotalAllocatedKobo += amount
		result.Items = append(result.Items, item)
	}

	if result.TotalPercentageBPS > 10_000 {
		result.addError(fmt.Sprintf(
			"Combined percentage rules (%s%%) exceed 100.00%%.",
			formatBasisPoints(result.TotalPercentageBPS),
		))
	}
	if grossKobo > 0 {
		result.RemainingBalanceKobo = available
	}
	return result
}

func percentageAmount(grossKobo, basisPoints int64) int64 {
	// Splitting the division avoids overflowing grossKobo*basisPoints.
	return (grossKobo/10_000)*basisPoints + ((grossKobo%10_000)*basisPoints)/10_000
}

func formatBasisPoints(basisPoints int64) string {
	whole, fraction := basisPoints/100, basisPoints%100
	return fmt.Sprintf("%d.%02d", whole, fraction)
}

func (p *Preview) addError(message string) {
	p.IsValid = false
	p.ValidationErrors = append(p.ValidationErrors, strings.TrimSpace(message))
}
