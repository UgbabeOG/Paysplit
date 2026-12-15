package monnify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	paystack "github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
)

func dedicatedInput() paystack.DedicatedAccountInput {
	return paystack.DedicatedAccountInput{
		Email: "ada@example.com", FirstName: "Ada", LastName: "Okafor", Phone: "+2348012345678",
	}
}

func recipientInput() paystack.TransferRecipientInput {
	return paystack.TransferRecipientInput{Name: "Mother", AccountNumber: "0123456789", BankCode: "058"}
}

func transferInput(recipientCode string) paystack.InitiateTransferInput {
	return paystack.InitiateTransferInput{
		AmountKobo: 10000000, RecipientCode: recipientCode, Reference: "TRX-1", Reason: "Monthly allocation",
	}
}

const (
	testAPIKey     = "MK_TEST_EXAMPLE"
	testSecret     = "test-secret-key"
	testContract   = "TESTCONTRACT1"
	hookdeckSecret = "31e093ec99d48c99502b2a72f4ffaefd"
	hookdeckBody   = `{"eventType":"SUCCESSFUL_TRANSACTION","eventData":{"transactionReference":"MNFY|20261118120000|000001","paymentReference":"order-1001","paidOn":"2026-11-18 12:00:00.0","amountPaid":5000.00,"settlementAmount":4925.00,"paymentStatus":"PAID","customer":{"email":"customer@example.com","name":"Ada Customer"}}}`
	hookdeckSig    = "5269d75e9a91bbc1b290d81409e2f454877c04f32074eb935f250fd128aa392800200f96f30e475de50e948abcec0d0df0d851195c9ac23e60e1d2877bebb8af"
	hookdeckBadSig = "f01d3006d25751cb71dca76f2bb936fd1bd1f72956d267d5fb65792777e82b513fbc131c728f804fd6b2138efb86b5318c4d0b1f096b8c5368981ebe01aaec79"
)

func writeEnvelope(w http.ResponseWriter, body any) {
	raw, _ := json.Marshal(body)
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"requestSuccessful":true,"responseMessage":"success","responseCode":"0","responseBody":` + string(raw) + `}`))
}

func newTestClient(t *testing.T, handler http.Handler) *Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	client, err := NewClient(testAPIKey, testSecret, testContract, server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return client
}

func loginHandler(counter *atomic.Int32) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/auth/login" || r.Method != http.MethodPost {
			http.NotFound(w, r)
			return
		}
		if counter != nil {
			counter.Add(1)
		}
		writeEnvelope(w, map[string]any{"accessToken": "tok-123", "expiresIn": 3600})
	}
}

func TestNewClientRequiresCredentials(t *testing.T) {
	if _, err := NewClient("", testSecret, testContract, ""); err == nil {
		t.Fatal("expected error for missing API key")
	}
	if _, err := NewClient(testAPIKey, "", testContract, ""); err == nil {
		t.Fatal("expected error for missing secret key")
	}
	if _, err := NewClient(testAPIKey, testSecret, "", ""); err == nil {
		t.Fatal("expected error for missing contract code")
	}
	client, err := NewClient(testAPIKey, testSecret, testContract, "")
	if err != nil {
		t.Fatal(err)
	}
	if client.baseURL != defaultBaseURL {
		t.Fatalf("baseURL = %q, want sandbox default %q", client.baseURL, defaultBaseURL)
	}
	if client.SignatureRequired() {
		t.Fatal("sandbox client must not require webhook signatures")
	}
	live, _ := NewClient(testAPIKey, testSecret, testContract, "https://api.monnify.com")
	if !live.SignatureRequired() {
		t.Fatal("live client must require webhook signatures")
	}
}

func TestWebhookSignatureMatchesPublishedVector(t *testing.T) {
	client, err := NewClient(testAPIKey, hookdeckSecret, testContract, "https://api.monnify.com")
	if err != nil {
		t.Fatal(err)
	}
	if !client.VerifyWebhookSignature([]byte(hookdeckBody), hookdeckSig) {
		t.Fatal("HMAC-SHA512 of raw body should match the published Monnify vector")
	}
	if client.VerifyWebhookSignature([]byte(hookdeckBody), hookdeckBadSig) {
		t.Fatal("plain SHA-512 (non-HMAC) signature must be rejected")
	}
	if client.VerifyWebhookSignature([]byte(hookdeckBody), "") {
		t.Fatal("empty signature must be rejected")
	}
}

func TestCreateReservedAccountAndTokenCaching(t *testing.T) {
	var logins atomic.Int32
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth/login", loginHandler(&logins))
	mux.HandleFunc("/api/v1/bank-transfer/reserved-accounts", func(w http.ResponseWriter, r *http.Request) {
		if got := r.Header.Get("Authorization"); got != "Bearer tok-123" {
			t.Errorf("Authorization = %q, want Bearer tok-123", got)
		}
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req["currencyCode"] != "NGN" || req["contractCode"] != testContract {
			t.Errorf("unexpected reserve payload: %v", req)
		}
		writeEnvelope(w, map[string]any{
			"accountNumber":        "9900910565",
			"accountName":          "Ada Okafor",
			"bankName":             "Moniepoint Microfinance Bank",
			"bankCode":             "50515",
			"reservationReference": "RESREF123",
			"status":               "ACTIVE",
		})
	})
	client := newTestClient(t, mux)

	for i := 0; i < 2; i++ {
		result, err := client.CreateDedicatedAccount(context.Background(), dedicatedInput())
		if err != nil {
			t.Fatal(err)
		}
		if result.AccountNumber != "9900910565" || result.BankName != "Moniepoint Microfinance Bank" ||
			result.BankCode != "50515" || result.ProviderAccountID != "RESREF123" || result.AssignmentStatus != "active" {
			t.Fatalf("unexpected result: %+v", result)
		}
		if !strings.HasPrefix(result.ProviderCustomerID, "PS-") {
			t.Fatalf("provider customer id = %q, want deterministic PS- reference", result.ProviderCustomerID)
		}
	}
	if got := logins.Load(); got != 1 {
		t.Fatalf("login called %d times, want 1 (token cached)", got)
	}
}

func TestCreateReservedAccountReusesExistingReference(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth/login", loginHandler(nil))
	mux.HandleFunc("/api/v1/bank-transfer/reserved-accounts/PS-EXISTING1", func(w http.ResponseWriter, r *http.Request) {
		writeEnvelope(w, map[string]any{
			"accountNumber":        "3000004533",
			"accountName":          "Ada Okafor",
			"bankName":             "Providus Bank",
			"bankCode":             "101",
			"reservationReference": "RESREF999",
			"status":               "ACTIVE",
		})
	})
	mux.HandleFunc("/api/v1/bank-transfer/reserved-accounts", func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("create endpoint must not be called when an active reservation exists")
		http.Error(w, "unexpected", http.StatusInternalServerError)
	})
	client := newTestClient(t, mux)

	input := dedicatedInput()
	input.CustomerCode = "PS-EXISTING1"
	result, err := client.CreateDedicatedAccount(context.Background(), input)
	if err != nil {
		t.Fatal(err)
	}
	if result.AccountNumber != "3000004533" || result.ProviderCustomerID != "PS-EXISTING1" {
		t.Fatalf("unexpected reused result: %+v", result)
	}
}

func TestVerifyIncomingPaymentConvertsNairaToKobo(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth/login", loginHandler(nil))
	mux.HandleFunc("/api/v1/transactions/MNFY-REF-1", func(w http.ResponseWriter, r *http.Request) {
		writeEnvelope(w, map[string]any{
			"transactionReference": "MNFY-REF-1",
			"paymentStatus":        "PAID",
			"amountPaid":           600000.00,
			"currency":             "NGN",
			"paymentMethod":        "ACCOUNT_TRANSFER",
			"paidOn":               "2026-12-15 09:30:00.0",
			"product":              map[string]any{"type": "RESERVED_ACCOUNT", "reference": "PS-ABC"},
			"destinationAccountInformation": map[string]any{
				"accountNumber": "9900910565",
				"bankName":      "Moniepoint Microfinance Bank",
			},
			"paymentSourceInformation": []map[string]any{
				{"accountName": "Employer Ltd", "bankName": "GTBank"},
			},
		})
	})
	client := newTestClient(t, mux)

	verified, err := client.VerifyIncomingPayment(context.Background(), "MNFY-REF-1")
	if err != nil {
		t.Fatal(err)
	}
	if verified.Status != "success" || verified.AmountKobo != 60000000 || verified.Channel != "reserved_account" ||
		verified.AccountNumber != "9900910565" || verified.SenderName != "Employer Ltd" {
		t.Fatalf("unexpected verified payment: %+v", verified)
	}
	if verified.PaidAt != "2026-12-15T09:30:00Z" {
		t.Fatalf("PaidAt = %q, want normalized RFC3339", verified.PaidAt)
	}
}

func TestTransferFlowNameEnquiryAndStatusMapping(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/v1/auth/login", loginHandler(nil))
	mux.HandleFunc("/api/v1/banks", func(w http.ResponseWriter, r *http.Request) {
		writeEnvelope(w, []map[string]any{{"name": "Guaranty Trust Bank", "code": "058"}})
	})
	mux.HandleFunc("/api/v2/disbursements/account/validate", func(w http.ResponseWriter, r *http.Request) {
		writeEnvelope(w, map[string]any{
			"accountNumber": "0123456789",
			"accountName":   "MOTHER EXAMPLE",
			"bankCode":      "058",
		})
	})
	mux.HandleFunc("/api/v2/disbursements/single", func(w http.ResponseWriter, r *http.Request) {
		var req map[string]any
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req["destinationAccountName"] != "MOTHER EXAMPLE" || req["amount"] != float64(100000) {
			t.Errorf("unexpected disbursement payload: %v", req)
		}
		writeEnvelope(w, map[string]any{"reference": req["reference"], "status": "SUCCESS", "sessionId": "SESSION1"})
	})
	mux.HandleFunc("/api/v2/disbursements/single/TRX-PENDING", func(w http.ResponseWriter, r *http.Request) {
		writeEnvelope(w, map[string]any{"reference": "TRX-PENDING", "status": "PENDING_AUTHORIZATION"})
	})
	client := newTestClient(t, mux)
	ctx := context.Background()

	recipient, err := client.CreateTransferRecipient(ctx, recipientInput())
	if err != nil {
		t.Fatal(err)
	}
	if recipient.RecipientCode != "058:0123456789" || recipient.AccountName != "MOTHER EXAMPLE" || recipient.BankName != "Guaranty Trust Bank" {
		t.Fatalf("unexpected recipient: %+v", recipient)
	}

	result, err := client.InitiateTransfer(ctx, transferInput(recipient.RecipientCode))
	if err != nil {
		t.Fatal(err)
	}
	if result.Status != "successful" || result.Reference != "TRX-1" {
		t.Fatalf("unexpected transfer result: %+v", result)
	}

	pending, err := client.VerifyTransfer(ctx, "TRX-PENDING")
	if err != nil {
		t.Fatal(err)
	}
	if pending.Status != "pending" {
		t.Fatalf("PENDING_AUTHORIZATION must map to pending (reconciliation), got %q", pending.Status)
	}
}
