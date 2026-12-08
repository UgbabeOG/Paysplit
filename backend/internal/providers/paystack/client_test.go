package paystack

import (
	"context"
	"crypto/hmac"
	"crypto/sha512"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"strings"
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
	macSecret := "sk_test_example"
	mac := hmac.New(sha512.New, []byte(macSecret))
	_, _ = mac.Write(raw)
	signature := hex.EncodeToString(mac.Sum(nil))
	if !client.VerifyWebhookSignature(raw, signature) {
		t.Fatal("raw Paystack webhook signature was rejected")
	}
	if client.VerifyWebhookSignature(append(raw, ' '), signature) {
		t.Fatal("modified webhook body was accepted")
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

func testClient(server *httptest.Server) *Client {
	return &Client{
		secretKey: "sk_test_example",
		baseURL:   server.URL,
		client:    server.Client(),
	}
}
