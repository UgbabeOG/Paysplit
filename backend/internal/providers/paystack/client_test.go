package paystack

import (
	"context"
	"crypto/hmac"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
)

func TestClientListsActiveBanksAndResolvesAccounts(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk_test_example" {
			http.Error(w, "missing provider authorization", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/bank":
			_, _ = w.Write([]byte(`{"status":true,"data":[{"name":"Active Bank","code":"001","active":true},{"name":"Inactive Bank","code":"002","active":false}]}`))
		case "/bank/resolve":
			if r.URL.Query().Get("account_number") != "0123456789" || r.URL.Query().Get("bank_code") != "001" {
				http.Error(w, "unexpected account resolution request", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"status":true,"data":{"account_number":"0123456789","account_name":"Ada Okafor"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	client := testClient(server)
	banks, err := client.ListBanks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(banks) != 1 || banks[0] != (Bank{Name: "Active Bank", Code: "001"}) {
		t.Fatalf("ListBanks() = %+v, want the active bank only", banks)
	}
	account, err := client.ResolveBankAccount(context.Background(), "0123456789", "001")
	if err != nil {
		t.Fatal(err)
	}
	if account.AccountName != "Ada Okafor" || account.AccountNumber != "0123456789" || account.BankCode != "001" {
		t.Fatalf("ResolveBankAccount() = %+v, want provider-resolved details", account)
	}
}

func TestClientFailsClosedOnProviderErrorsAndInvalidCredentials(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"status":false,"message":"provider failure"}`))
	}))
	defer server.Close()
	client := testClient(server)
	if _, err := client.ListBanks(context.Background()); err == nil {
		t.Fatal("ListBanks() accepted a provider failure")
	}
	if _, err := NewClient(""); err == nil {
		t.Fatal("NewClient() accepted missing credentials")
	}
	if _, err := NewClient("sk_live_example"); err == nil {
		t.Fatal("NewClient() accepted live credentials")
	}
}

func TestWebhookSignatureUsesRawBodyAndSHA512(t *testing.T) {
	client := testClient(&httptest.Server{})
	raw := []byte(`{"event":"charge.success","data":{"reference":"ref_123"}}`)
	macSecret := "webhook-secret"
	client.SetWebhookSecret(macSecret)
	mac := hmac.New(sha512.New, []byte(macSecret))
	_, _ = mac.Write(raw)
	signature := hex.EncodeToString(mac.Sum(nil))
	if !client.VerifyWebhookSignature(raw, signature) {
		t.Fatal("raw Paystack webhook signature was rejected")
	}
	if !client.VerifyWebhookSignature(raw, "v1="+signature) {
		t.Fatal("versioned Paystack webhook signature was rejected")
	}
	if client.VerifyWebhookSignature(append(raw, ' '), signature) {
		t.Fatal("modified webhook body was accepted")
	}
}

func TestNilClientWebhookVerificationFailsClosed(t *testing.T) {
	var client *Client
	client.SetWebhookSecret("sk_test_example") // must not panic
	if client.VerifyWebhookSignature([]byte(`{}`), "any-signature") {
		t.Fatal("nil client accepted a webhook signature")
	}
}

func TestResolutionNetworkErrorsDoNotExposeAccountNumber(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	server.Close()
	client := testClient(server)
	_, err := client.ResolveBankAccount(context.Background(), "0123456789", "058")
	if err == nil {
		t.Fatal("ResolveBankAccount() unexpectedly succeeded against a closed endpoint")
	}
	if strings.Contains(err.Error(), "0123456789") {
		t.Fatalf("provider error exposed account number: %v", err)
	}
}

func TestCreateDedicatedAccountAndFallback(t *testing.T) {
	assignCalls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/dedicated_account/assign":
			assignCalls++
			var payload map[string]any
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Errorf("decode assign request: %v", err)
			} else if payload["preferred_bank"] != "test-bank" {
				t.Errorf("preferred_bank = %v, want test-bank", payload["preferred_bank"])
			}
			if assignCalls == 1 {
				_, _ = w.Write([]byte(`{"status":true,"data":{"customer":{"customer_code":"CUS_1"},"dedicated_account":{"id":101,"account_number":"9900112233","account_name":"ADA OKAFOR","bank":{"name":"Test Bank","slug":"test-bank"}}}}`))
				return
			}
			http.Error(w, `{"status":false,"message":"assign unavailable"}`, http.StatusBadRequest)
		case "/customer":
			_, _ = w.Write([]byte(`{"status":true,"data":{"customer_code":"CUS_FALLBACK"}}`))
		case "/dedicated_account":
			var payload map[string]any
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Errorf("decode dedicated account request: %v", err)
			} else if payload["preferred_bank"] != "test-bank" {
				t.Errorf("preferred_bank = %v, want test-bank", payload["preferred_bank"])
			}
			_, _ = w.Write([]byte(`{"status":true,"data":{"id":"202","account_number":"8800112233","account_name":"ADA FALLBACK","bank":{"name":"Titan Paystack","slug":"titan-paystack"}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	client := testClient(server)
	res, err := client.CreateDedicatedAccount(context.Background(), DedicatedAccountInput{
		Email: "ada@example.com", FirstName: "Ada", LastName: "Okafor", Phone: "+2348000000000",
	})
	if err != nil {
		t.Fatal(err)
	}
	if res.AccountNumber != "9900112233" || res.ProviderCustomerID != "CUS_1" || res.BankCode != "test-bank" {
		t.Fatalf("unexpected direct DVA result: %+v", res)
	}

	fallbackRes, err := client.CreateDedicatedAccount(context.Background(), DedicatedAccountInput{
		Email: "ada2@example.com", FirstName: "Ada", LastName: "Fallback",
	})
	if err != nil {
		t.Fatal(err)
	}
	if fallbackRes.AccountNumber != "8800112233" || fallbackRes.ProviderCustomerID != "CUS_FALLBACK" {
		t.Fatalf("unexpected fallback DVA result: %+v", fallbackRes)
	}
}

func TestCreateTransferRecipientAndVerifyIncomingPayment(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/transferrecipient":
			_, _ = w.Write([]byte(`{"status":true,"data":{"recipient_code":"RCP_123","details":{"account_name":"CHIDI NWOSU","bank_name":"GTBank"}}}`))
		case "/transaction/verify/ref_salary_1":
			_, _ = w.Write([]byte(`{"status":true,"data":{"status":"success","reference":"ref_salary_1","amount":60000000,"currency":"NGN","channel":"dedicated_nuban","authorization":{"receiver_bank_account_number":"9900112233","sender_name":"Acme Payroll","sender_bank":"Wema Bank"}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	client := testClient(server)
	rcp, err := client.CreateTransferRecipient(context.Background(), TransferRecipientInput{
		Name: "Chidi Nwosu", AccountNumber: "0123456789", BankCode: "058",
	})
	if err != nil || rcp.RecipientCode != "RCP_123" || rcp.BankName != "GTBank" {
		t.Fatalf("CreateTransferRecipient() = %+v, err=%v", rcp, err)
	}

	verified, err := client.VerifyIncomingPayment(context.Background(), "ref_salary_1")
	if err != nil || verified.AmountKobo != 60000000 || verified.AccountNumber != "9900112233" || verified.Channel != "dedicated_nuban" {
		t.Fatalf("VerifyIncomingPayment() = %+v, err=%v", verified, err)
	}
}

func TestCreateDedicatedAccountReusesCustomerFromIncompleteAssignment(t *testing.T) {
	var customerCalls atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/dedicated_account/assign":
			_, _ = w.Write([]byte(`{"status":true,"data":{"customer":{"customer_code":"CUS_ASYNC"},"dedicated_account":{"id":303}}}`))
		case "/customer":
			customerCalls.Add(1)
			http.Error(w, "unexpected duplicate customer creation", http.StatusBadRequest)
		case "/dedicated_account":
			var payload map[string]any
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Errorf("decode dedicated account request: %v", err)
			}
			if payload["customer"] != "CUS_ASYNC" || payload["preferred_bank"] != "test-bank" {
				t.Errorf("dedicated account request = %v, want existing customer and test-bank", payload)
			}
			_, _ = w.Write([]byte(`{"status":true,"data":{"id":404,"account_number":"7700112233","account_name":"ADA ASYNC","bank":{"name":"Test Bank","slug":"test-bank"}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	result, err := testClient(server).CreateDedicatedAccount(context.Background(), DedicatedAccountInput{
		Email: "ada-async@example.com", FirstName: "Ada", LastName: "Async",
	})
	if err != nil {
		t.Fatal(err)
	}
	if customerCalls.Load() != 0 || result.ProviderCustomerID != "CUS_ASYNC" || result.AccountNumber != "7700112233" {
		t.Fatalf("unexpected async assignment result: %+v; customer endpoint calls=%d", result, customerCalls.Load())
	}
}

func TestVerifyIncomingPaymentRejectsMissingOrForeignCurrency(t *testing.T) {
	for _, test := range []struct {
		name     string
		currency string
	}{
		{name: "missing currency"},
		{name: "foreign currency", currency: "USD"},
	} {
		t.Run(test.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				payload, err := json.Marshal(map[string]any{
					"status": true,
					"data": map[string]any{
						"status": "success", "reference": "ref_salary_1", "amount": 60000000,
						"currency": test.currency, "channel": "dedicated_nuban",
						"authorization": map[string]string{"receiver_bank_account_number": "9900112233"},
					},
				})
				if err != nil {
					t.Errorf("marshal provider response: %v", err)
					return
				}
				_, _ = w.Write(payload)
			}))
			defer server.Close()

			if _, err := testClient(server).VerifyIncomingPayment(context.Background(), "ref_salary_1"); err == nil {
				t.Fatal("VerifyIncomingPayment accepted a transaction without NGN currency")
			}
		})
	}
}

func TestInitiateTransferMarksNetworkFailuresAsUncertainAndVerifyResolves(t *testing.T) {
	closed := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	closed.Close()
	_, err := testClient(closed).InitiateTransfer(context.Background(), InitiateTransferInput{
		AmountKobo: 5000000, RecipientCode: "RCP_1", Reference: "tr_1", Reason: "Rent",
	})
	if err == nil || !IsUncertainError(err) {
		t.Fatalf("expected uncertain APIError on transport failure, got %v", err)
	}

	verifyServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/transfer/verify/tr_ok":
			_, _ = w.Write([]byte(`{"status":true,"data":{"status":"success","reference":"tr_ok","transfer_code":"TRF_OK"}}`))
		case "/transfer/verify/tr_fail":
			_, _ = w.Write([]byte(`{"status":true,"data":{"status":"failed","reference":"tr_fail","transfer_code":"TRF_FAIL","reason":"Insufficient bank liquidity"}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer verifyServer.Close()

	vc := testClient(verifyServer)
	okRes, err := vc.VerifyTransfer(context.Background(), "tr_ok")
	if err != nil || okRes.Status != "successful" || okRes.TransferCode != "TRF_OK" {
		t.Fatalf("VerifyTransfer(tr_ok) = %+v, err=%v", okRes, err)
	}
	failRes, err := vc.VerifyTransfer(context.Background(), "tr_fail")
	if err != nil || failRes.Status != "failed" || !strings.Contains(failRes.FailureReason, "liquidity") {
		t.Fatalf("VerifyTransfer(tr_fail) = %+v, err=%v", failRes, err)
	}
}

func testClient(server *httptest.Server) *Client {
	return &Client{
		secretKey: "sk_test_example",
		baseURL:   server.URL,
		client:    server.Client(),
	}
}
