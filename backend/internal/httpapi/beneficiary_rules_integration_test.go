package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	"github.com/UgbabeOG/Paysplit/backend/internal/database"
	kystore "github.com/UgbabeOG/Paysplit/backend/internal/kyc"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/monnify"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/ninja"
	"github.com/UgbabeOG/Paysplit/backend/internal/users"
)

func TestBeneficiaryAndRuleAPIsEnforceOwnershipAndAllocationLimits(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL beneficiary and rule integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	ownerSubject := "user_rules_owner_" + suffix
	otherSubject := "user_rules_other_" + suffix
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanupCancel()
		tx, err := pool.Begin(cleanupCtx)
		if err != nil {
			t.Errorf("begin HTTP integration cleanup: %v", err)
			return
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		subjects := []string{ownerSubject, otherSubject}
		if _, err := tx.Exec(cleanupCtx, `
			DELETE FROM financial_accounts
			WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = ANY($1::text[]))`, subjects); err != nil {
			t.Errorf("delete HTTP integration accounts: %v", err)
			return
		}
		if _, err := tx.Exec(cleanupCtx, `DELETE FROM users WHERE auth_provider_id = ANY($1::text[])`, subjects); err != nil {
			t.Errorf("delete HTTP integration users: %v", err)
			return
		}
		if err := tx.Commit(cleanupCtx); err != nil {
			t.Errorf("commit HTTP integration cleanup: %v", err)
		}
	})

	ownerID, err := users.ProvisionClerkUser(ctx, pool, auth.ClerkUser{
		ID: ownerSubject, Email: "rules-owner-" + suffix + "@example.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	otherID, err := users.ProvisionClerkUser(ctx, pool, auth.ClerkUser{
		ID: otherSubject, Email: "rules-other-" + suffix + "@example.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	server := New(pool, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	server.payment = testBankProvider{}
	_ = server.Handler()

	firstBeneficiaryResponse := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/beneficiaries", `{
		"name":"Mother","category":"Family","relationship":"Mother","bankCode":"058",
		"bankName":"Untrusted Bank","accountNumber":"0123456789","accountName":"Untrusted Name"
	}`, server.createBeneficiary)
	if firstBeneficiaryResponse.Code != http.StatusCreated {
		t.Fatalf("create beneficiary = %d %s", firstBeneficiaryResponse.Code, firstBeneficiaryResponse.Body.String())
	}
	var firstBeneficiaryEnvelope struct {
		Beneficiary beneficiaryResponse `json:"beneficiary"`
	}
	if err := json.Unmarshal(firstBeneficiaryResponse.Body.Bytes(), &firstBeneficiaryEnvelope); err != nil {
		t.Fatal(err)
	}
	firstBeneficiary := firstBeneficiaryEnvelope.Beneficiary
	if !firstBeneficiary.IsVerified || firstBeneficiary.AccountName != "Provider Verified Name" || firstBeneficiary.BankName != "Provider Bank" {
		t.Fatalf("created beneficiary trusted client identity details: %+v", firstBeneficiary)
	}

	secondBeneficiaryResponse := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/beneficiaries", `{
		"name":"Brother","category":"Family","relationship":"Brother","bankCode":"058",
		"accountNumber":"0123456780"
	}`, server.createBeneficiary)
	if secondBeneficiaryResponse.Code != http.StatusCreated {
		t.Fatalf("create second beneficiary = %d %s", secondBeneficiaryResponse.Code, secondBeneficiaryResponse.Body.String())
	}
	var secondBeneficiaryEnvelope struct {
		Beneficiary beneficiaryResponse `json:"beneficiary"`
	}
	if err := json.Unmarshal(secondBeneficiaryResponse.Body.Bytes(), &secondBeneficiaryEnvelope); err != nil {
		t.Fatal(err)
	}
	secondBeneficiary := secondBeneficiaryEnvelope.Beneficiary

	firstRuleResponse := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/rules", fmt.Sprintf(`{
		"name":"Mother support","destinationType":"beneficiary","beneficiaryId":%q,"savingsWalletId":null,
		"ruleType":"percentage","fixedAmountKobo":null,"percentageBps":6000,"priority":1,"isActive":true
	}`, firstBeneficiary.ID), server.createRule)
	if firstRuleResponse.Code != http.StatusCreated {
		t.Fatalf("create first rule = %d %s", firstRuleResponse.Code, firstRuleResponse.Body.String())
	}
	secondRulePayload := fmt.Sprintf(`{
		"name":"Brother support","destinationType":"beneficiary","beneficiaryId":%q,"savingsWalletId":null,
		"ruleType":"percentage","fixedAmountKobo":null,"percentageBps":5000,"priority":2,"isActive":true
	}`, secondBeneficiary.ID)
	tooMuchResponse := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/rules", secondRulePayload, server.createRule)
	if tooMuchResponse.Code != http.StatusBadRequest {
		t.Fatalf("create over-allocated percentage rule = %d %s, want 400", tooMuchResponse.Code, tooMuchResponse.Body.String())
	}

	var firstRuleEnvelope struct {
		Rule allocationRuleResponse `json:"rule"`
	}
	if err := json.Unmarshal(firstRuleResponse.Body.Bytes(), &firstRuleEnvelope); err != nil {
		t.Fatal(err)
	}
	updatedRuleResponse := invokeUserHandler(t, ownerID, http.MethodPut, "/api/v1/rules/"+firstRuleEnvelope.Rule.ID, `{"isActive":false}`, server.updateRule)
	if updatedRuleResponse.Code != http.StatusOK {
		t.Fatalf("deactivate rule = %d %s", updatedRuleResponse.Code, updatedRuleResponse.Body.String())
	}
	secondRuleResponse := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/rules", secondRulePayload, server.createRule)
	if secondRuleResponse.Code != http.StatusCreated {
		t.Fatalf("create rule after deactivation = %d %s", secondRuleResponse.Code, secondRuleResponse.Body.String())
	}
	savingsRulePayload := `{
		"name":"Savings","destinationType":"savings","beneficiaryId":null,"savingsWalletId":null,
		"ruleType":"fixed","fixedAmountKobo":10000,"percentageBps":null,"priority":3,"isActive":true
	}`
	savingsRuleResponse := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/rules", savingsRulePayload, server.createRule)
	if savingsRuleResponse.Code != http.StatusCreated {
		t.Fatalf("create savings rule using default wallet = %d %s", savingsRuleResponse.Code, savingsRuleResponse.Body.String())
	}
	duplicateSavingsRule := invokeUserHandler(t, ownerID, http.MethodPost, "/api/v1/rules", savingsRulePayload, server.createRule)
	if duplicateSavingsRule.Code != http.StatusConflict {
		t.Fatalf("create duplicate savings rule = %d %s, want 409", duplicateSavingsRule.Code, duplicateSavingsRule.Body.String())
	}

	otherDeleteResponse := invokeUserHandler(t, otherID, http.MethodDelete, "/api/v1/beneficiaries/"+firstBeneficiary.ID, "", server.deleteBeneficiary)
	if otherDeleteResponse.Code != http.StatusNotFound {
		t.Fatalf("other user beneficiary deletion = %d %s, want 404", otherDeleteResponse.Code, otherDeleteResponse.Body.String())
	}
	inUseResponse := invokeUserHandler(t, ownerID, http.MethodDelete, "/api/v1/beneficiaries/"+firstBeneficiary.ID, "", server.deleteBeneficiary)
	if inUseResponse.Code != http.StatusConflict {
		t.Fatalf("delete linked beneficiary = %d %s, want 409", inUseResponse.Code, inUseResponse.Body.String())
	}
	forcedDeleteResponse := invokeUserHandler(t, ownerID, http.MethodDelete, "/api/v1/beneficiaries/"+firstBeneficiary.ID+"?force=true", "", server.deleteBeneficiary)
	if forcedDeleteResponse.Code != http.StatusOK {
		t.Fatalf("forced beneficiary deletion = %d %s", forcedDeleteResponse.Code, forcedDeleteResponse.Body.String())
	}
}

type testBankProvider struct{}

func (testBankProvider) ListBanks(context.Context) ([]monnify.Bank, error) {
	return []monnify.Bank{{Name: "Provider Bank", Code: "058"}}, nil
}

func (testBankProvider) ResolveBankAccount(_ context.Context, accountNumber, bankCode string) (monnify.ResolvedAccount, error) {
	return monnify.ResolvedAccount{
		AccountNumber: accountNumber,
		AccountName:   "Provider Verified Name",
		BankCode:      bankCode,
	}, nil
}

func (testBankProvider) VerifyWebhookSignature([]byte, string) bool {
	return false
}

func (testBankProvider) VerifyIncomingPayment(context.Context, string) (monnify.VerifiedIncomingPayment, error) {
	return monnify.VerifiedIncomingPayment{}, nil
}

func TestNINVerificationStoresOnlyMaskedAndHashedValue(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL KYC integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := database.Migrate(ctx, databaseURL); err != nil {
		t.Fatal(err)
	}
	pool, err := database.Open(ctx, databaseURL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)

	suffix := fmt.Sprintf("%d", time.Now().UnixNano())
	subject := "user_kyc_" + suffix
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanupCancel()
		tx, err := pool.Begin(cleanupCtx)
		if err != nil {
			t.Errorf("begin KYC integration cleanup: %v", err)
			return
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		if _, err := tx.Exec(cleanupCtx, `
			DELETE FROM financial_accounts
			WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`, subject); err != nil {
			t.Errorf("delete KYC integration accounts: %v", err)
			return
		}
		if _, err := tx.Exec(cleanupCtx, `DELETE FROM users WHERE auth_provider_id = $1`, subject); err != nil {
			t.Errorf("delete KYC integration user: %v", err)
			return
		}
		if err := tx.Commit(cleanupCtx); err != nil {
			t.Errorf("commit KYC integration cleanup: %v", err)
		}
	})
	userID, err := users.ProvisionClerkUser(ctx, pool, auth.ClerkUser{
		ID: subject, Email: "kyc-" + suffix + "@example.test",
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `UPDATE users SET first_name = 'Ada', last_name = 'Okafor' WHERE id = $1`, userID); err != nil {
		t.Fatal(err)
	}

	secrets, err := kystore.NewSecrets(strings.Repeat("ab", 32), strings.Repeat("cd", 32))
	if err != nil {
		t.Fatal(err)
	}
	server := New(pool, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	server.ConfigureKYC(nil, secrets)
	nin := "12345678901"
	payload := `{"kycRegion":"NG","ngIdType":"nin","nin":"` + nin + `","dob":"1990-05-17"}`
	response := invokeUserHandler(t, userID, http.MethodPost, "/api/v1/kyc/initiate", payload, server.initiateKYC)
	if response.Code != http.StatusServiceUnavailable {
		t.Fatalf("initiate KYC without provider = %d %s, want provider unavailable", response.Code, response.Body.String())
	}

	var ninMasked, ninEncrypted, ninHash, status string
	if err := pool.QueryRow(ctx, `
		SELECT nin_masked, nin_encrypted, nin_hash, status
		FROM kyc_records WHERE user_id = $1`, userID,
	).Scan(&ninMasked, &ninEncrypted, &ninHash, &status); err != nil {
		t.Fatal(err)
	}
	if ninMasked != "" || ninEncrypted != "" || ninHash != "" || status != "unverified" {
		t.Fatalf("unexpected KYC storage without a provider: masked=%q encrypted=%q hash=%q status=%q",
			ninMasked, ninEncrypted, ninHash, status)
	}

	provider := &testVerifiedKYCProvider{}
	server.ConfigureKYC(provider, secrets)
	providerResponse := invokeUserHandler(t, userID, http.MethodPost, "/api/v1/kyc/initiate", payload, server.initiateKYC)
	if providerResponse.Code != http.StatusOK ||
		!strings.Contains(providerResponse.Body.String(), `"status":"verified"`) ||
		!strings.Contains(providerResponse.Body.String(), `"ninMasked":"*******8901"`) ||
		strings.Contains(providerResponse.Body.String(), nin) {
		t.Fatalf("initiate provider-backed KYC = %d %s", providerResponse.Code, providerResponse.Body.String())
	}
	if provider.nin != nin || provider.firstName != "Ada" || provider.lastName != "Okafor" {
		t.Fatalf("provider input = NIN set:%t, first=%q, last=%q",
			provider.nin != "", provider.firstName, provider.lastName)
	}
	var providerCode, livenessStatus, providerReference string
	if err := pool.QueryRow(ctx, `
		SELECT status, provider_code, nin_masked, nin_encrypted, nin_hash, liveness_status, provider_reference
		FROM kyc_records WHERE user_id = $1`, userID,
	).Scan(&status, &providerCode, &ninMasked, &ninEncrypted, &ninHash, &livenessStatus, &providerReference); err != nil {
		t.Fatal(err)
	}
	if status != "verified" || providerCode != "VERIFIED" || ninMasked != "*******8901" ||
		ninEncrypted != "" || ninHash == "" || livenessStatus != "not_started" || providerReference != "" {
		t.Fatalf("stored NIN result = status %q code %q masked %q encrypted set %t hash set %t liveness %q ref set %t",
			status, providerCode, ninMasked, ninEncrypted != "", ninHash != "", livenessStatus, providerReference != "")
	}

	statusResponse := invokeUserHandler(t, userID, http.MethodGet, "/api/v1/kyc/status", "", server.getKYCStatus)
	if statusResponse.Code != http.StatusOK || !strings.Contains(statusResponse.Body.String(), `"provider":"ninja"`) {
		t.Fatalf("KYC status = %d %s", statusResponse.Code, statusResponse.Body.String())
	}
}

type testVerifiedKYCProvider struct {
	nin       string
	firstName string
	lastName  string
}

func (testVerifiedKYCProvider) IsConfigured() bool { return true }

func (testVerifiedKYCProvider) HasHostedFlow() bool { return false }

func (provider *testVerifiedKYCProvider) VerifyNIN(_ context.Context, nin, firstName, lastName string) (ninja.NINVerification, error) {
	provider.nin = nin
	provider.firstName = firstName
	provider.lastName = lastName
	score := 1.0
	return ninja.NINVerification{Found: true, Verified: true, Recommendation: "accept", Score: &score}, nil
}

func (testVerifiedKYCProvider) GetVerification(context.Context, string) (ninja.Verification, error) {
	return ninja.Verification{}, nil
}

func invokeUserHandler(t *testing.T, userID, method, path, body string, handler http.HandlerFunc) *httptest.ResponseRecorder {
	t.Helper()
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	request = request.WithContext(context.WithValue(request.Context(), userIDContextKey{}, userID))
	id := path[strings.LastIndex(path, "/")+1:]
	if query := strings.IndexByte(id, '?'); query >= 0 {
		id = id[:query]
	}
	request.SetPathValue("id", id)
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, request)
	return response
}
