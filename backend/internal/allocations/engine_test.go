package allocations

import (
	"encoding/json"
	"math"
	"reflect"
	"strings"
	"testing"
)

func testRule(id, name, kind string, priority int) Rule {
	return Rule{
		ID: id, Name: name, DestinationType: Beneficiary, BeneficiaryID: "beneficiary-1",
		RuleType: kind, Priority: priority, Active: true, DestinationActive: true,
	}
}

func TestCalculateMixedRulesAndRemainder(t *testing.T) {
	percent := testRule("1", "Ten percent", Percentage, 1)
	percent.PercentageBPS = 1000
	mother := testRule("2", "Mother", Fixed, 2)
	mother.FixedAmountKobo = 10_000_000
	brother := testRule("3", "Brother", Fixed, 3)
	brother.FixedAmountKobo = 5_000_000
	savings := testRule("4", "Savings", Fixed, 4)
	savings.DestinationType, savings.BeneficiaryID, savings.SavingsWalletID = Savings, "", "wallet-1"
	savings.FixedAmountKobo = 20_000_000

	got := Calculate(60_000_000, []Rule{brother, savings, percent, mother})
	if !got.IsValid || got.TotalAllocatedKobo != 41_000_000 || got.RemainingBalanceKobo != 19_000_000 {
		t.Fatalf("unexpected preview: %+v", got)
	}
}

func TestCalculateRoundsDownWithoutOverflow(t *testing.T) {
	rule := testRule("1", "Percent", Percentage, 1)
	rule.PercentageBPS = 3333
	got := Calculate(10_001, []Rule{rule})
	if !got.IsValid || got.Items[0].AmountKobo != 3333 || got.RemainingBalanceKobo != 6668 {
		t.Fatalf("unexpected rounded preview: %+v", got)
	}

	rule.PercentageBPS = 10_000
	got = Calculate(math.MaxInt64, []Rule{rule})
	if !got.IsValid || got.Items[0].AmountKobo != math.MaxInt64 || got.RemainingBalanceKobo != 0 {
		t.Fatalf("maximum supported amount overflowed: %+v", got)
	}
}

func TestCalculateSkipsUnfundedRuleAndKeepsOrderingDeterministic(t *testing.T) {
	first := testRule("b", "Unfunded", Fixed, 1)
	first.FixedAmountKobo = 7_000
	second := testRule("a", "Funded", Fixed, 1)
	second.FixedAmountKobo = 4_000
	second.CreatedAt = "2026-01-01"
	first.CreatedAt = "2026-01-01"

	got := Calculate(5_000, []Rule{first, second})
	if !reflect.DeepEqual([]string{got.Items[0].RuleID, got.SkippedItems[0].RuleID}, []string{"a", "b"}) {
		t.Fatalf("unexpected deterministic allocation order: %+v", got)
	}
	if got.TotalAllocatedKobo+got.RemainingBalanceKobo != 5_000 {
		t.Fatalf("allocation does not conserve gross: %+v", got)
	}
}

func TestCalculateRejectsInvalidRulesAndPercentageTotal(t *testing.T) {
	invalid := testRule("1", "Invalid", Percentage, 1)
	invalid.PercentageBPS = 10_001
	got := Calculate(100, []Rule{invalid})
	if got.IsValid || len(got.ValidationErrors) == 0 {
		t.Fatalf("expected invalid percentage to be rejected: %+v", got)
	}

	a := testRule("a", "A", Percentage, 1)
	a.PercentageBPS = 6000
	b := testRule("b", "B", Percentage, 2)
	b.PercentageBPS = 5000
	got = Calculate(100, []Rule{a, b})
	if got.IsValid || got.TotalPercentageBPS != 11_000 {
		t.Fatalf("expected combined percentage validation: %+v", got)
	}
}

func TestCalculateRejectsNonPositiveGross(t *testing.T) {
	got := Calculate(0, nil)
	if got.IsValid || got.GrossSalaryKobo != 0 || len(got.ValidationErrors) != 1 {
		t.Fatalf("unexpected zero-amount result: %+v", got)
	}
}

func TestPreviewPreservesNullablePercentageField(t *testing.T) {
	rule := testRule("fixed-rule", "Fixed", Fixed, 1)
	rule.FixedAmountKobo = 10
	result := Calculate(100, []Rule{rule})
	encoded, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(encoded), `"percentageBps":null`) {
		t.Fatalf("fixed allocation preview omitted nullable percentageBps: %s", encoded)
	}
}
