package pdf

import (
	"bytes"
	"testing"
)

func TestGenerateTransactionReceiptProducesValidPDF(t *testing.T) {
	raw, err := GenerateTransactionReceipt(ReceiptData{
		ReceiptID:         "tx-1234",
		AccountHolder:     "Ada Okafor",
		AccountEmail:      "ada@example.test",
		TransactionType:   "beneficiary_transfer",
		DestinationLabel:  "Family Support (GTBank)",
		AmountKobo:        2500000,
		Status:            "successful",
		Provider:          "paystack",
		ProviderReference: "ps_trf_001",
		CreatedAt:         "2026-04-01T12:00:00Z",
	})
	if err != nil {
		t.Fatalf("GenerateTransactionReceipt() error = %v", err)
	}
	if !bytes.HasPrefix(raw, []byte("%PDF-1.4")) {
		t.Fatalf("missing PDF header: %q", string(raw[:16]))
	}
	if !bytes.Contains(raw, []byte("NGN 25,000.00")) || !bytes.Contains(raw, []byte("Ada Okafor")) {
		t.Fatal("receipt PDF missing expected content")
	}
}

func TestGenerateAccountStatementHandlesMultiPage(t *testing.T) {
	txs := make([]StatementEntry, 0, 75)
	for i := 0; i < 75; i++ {
		txs = append(txs, StatementEntry{
			Date:        "2026-04-01",
			Type:        "beneficiary_transfer",
			Reference:   "ref",
			Description: "Rent split",
			Status:      "successful",
			AmountKobo:  100000,
		})
	}
	raw, err := GenerateAccountStatement(StatementData{
		AccountHolder: "Ada Okafor",
		Email:         "ada@example.test",
		GeneratedAt:   "2026-04-01T12:00:00Z",
		PeriodLabel:   "All time",
		Summary: StatementSummary{
			TotalInflowKobo:        10000000,
			TotalDisbursedKobo:     7500000,
			CollectionBalanceKobo:  1500000,
			SavingsBalanceKobo:     1000000,
			ReconciliationBalanced: true,
		},
		Transactions: txs,
	})
	if err != nil {
		t.Fatalf("GenerateAccountStatement() error = %v", err)
	}
	if !bytes.Contains(raw, []byte("/Count 2")) {
		t.Fatal("expected multi-page statement PDF for 75 rows")
	}
	if !bytes.Contains(raw, []byte("BALANCED")) {
		t.Fatal("statement PDF missing ledger reconciliation status")
	}
}
