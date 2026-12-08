package auth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestVerifierValidatesSignatureIssuerAudienceAndExpiry(t *testing.T) {
	privateKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	keyID := "clerk-key"
	jwks := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"keys": []map[string]string{{
				"kid": keyID, "kty": "RSA", "alg": "RS256", "use": "sig",
				"n": base64.RawURLEncoding.EncodeToString(privateKey.N.Bytes()),
				"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(privateKey.E)).Bytes()),
			}},
		})
	}))
	defer jwks.Close()

	verifier, err := NewVerifier("https://issuer.example/", "paysplit", jwks.URL)
	if err != nil {
		t.Fatal(err)
	}

	validToken := signToken(t, privateKey, keyID, map[string]any{
		"sub": "user_123", "iss": "https://issuer.example", "aud": []string{"other", "paysplit"},
		"email": "USER@example.test", "exp": time.Now().Add(time.Minute).Unix(),
	})
	claims, err := verifier.Verify(context.Background(), validToken)
	if err != nil || claims.Subject != "user_123" || claims.Email != "user@example.test" {
		t.Fatalf("Verify() = %+v, %v; want verified Clerk claims", claims, err)
	}

	tests := []struct {
		name   string
		claims map[string]any
	}{
		{"wrong issuer", map[string]any{"sub": "user_123", "iss": "https://attacker.example", "aud": "paysplit", "exp": time.Now().Add(time.Minute).Unix()}},
		{"wrong audience", map[string]any{"sub": "user_123", "iss": "https://issuer.example", "aud": "other", "exp": time.Now().Add(time.Minute).Unix()}},
		{"expired", map[string]any{"sub": "user_123", "iss": "https://issuer.example", "aud": "paysplit", "exp": time.Now().Add(-time.Minute).Unix()}},
		{"missing expiration", map[string]any{"sub": "user_123", "iss": "https://issuer.example", "aud": "paysplit"}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			token := signToken(t, privateKey, keyID, test.claims)
			if _, err := verifier.Verify(context.Background(), token); err == nil {
				t.Fatal("Verify() unexpectedly accepted invalid claims")
			}
		})
	}

	header, payload, _ := splitToken(t, validToken)
	invalidSignature := header + "." + payload + "." + base64.RawURLEncoding.EncodeToString(make([]byte, privateKey.Size()))
	if _, err := verifier.Verify(context.Background(), invalidSignature); err == nil {
		t.Fatal("Verify() unexpectedly accepted an invalid signature")
	}
}

func TestClerkClientLoadsOnlyPrimaryIdentityFields(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/users/user_123" || r.Header.Get("Authorization") != "Bearer test-secret" {
			http.Error(w, "unexpected request", http.StatusBadRequest)
			return
		}
		_, _ = w.Write([]byte(`{
			"id":"user_123",
			"first_name":"Ada",
			"last_name":"Okafor",
			"primary_email_address_id":"email_primary",
			"primary_phone_number_id":"phone_primary",
			"email_addresses":[
				{"id":"email_other","email_address":"other@example.test","verification":{"status":"verified"}},
				{"id":"email_primary","email_address":"ADA@example.test","verification":{"status":"verified"}}
			],
			"phone_numbers":[{"id":"phone_primary","phone_number":"+2348000000000"}]
		}`))
	}))
	defer server.Close()

	client, err := NewClerkClient("test-secret")
	if err != nil {
		t.Fatal(err)
	}
	client.baseURL = server.URL + "/v1"
	client.client = server.Client()
	user, err := client.GetUser(context.Background(), "user_123")
	if err != nil {
		t.Fatal(err)
	}
	if user.ID != "user_123" || user.Email != "ada@example.test" || !user.EmailVerified ||
		user.FirstName != "Ada" || user.LastName != "Okafor" || user.Phone != "+2348000000000" {
		t.Fatalf("GetUser() = %+v, want selected primary user identity", user)
	}
}

func TestClerkClientRejectsSubjectMismatchAndMissingPrimaryEmail(t *testing.T) {
	for _, responseBody := range []string{
		`{"id":"another_user","primary_email_address_id":"email_1","email_addresses":[{"id":"email_1","email_address":"a@example.test"}]}`,
		`{"id":"user_123","email_addresses":[{"id":"email_1","email_address":"a@example.test"}]}`,
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(responseBody))
		}))
		client, err := NewClerkClient("test-secret")
		if err != nil {
			server.Close()
			t.Fatal(err)
		}
		client.baseURL = server.URL + "/v1"
		client.client = server.Client()
		if _, err := client.GetUser(context.Background(), "user_123"); err == nil {
			server.Close()
			t.Fatal("GetUser() accepted an invalid provider identity")
		}
		server.Close()
	}
}

func TestClerkClientRejectsMalformedPrimaryEmail(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"id":"user_123","primary_email_address_id":"email_1","email_addresses":[{"id":"email_1","email_address":"not an email"}]}`))
	}))
	defer server.Close()
	client, _ := NewClerkClient("test-secret")
	client.baseURL = strings.TrimSuffix(server.URL, "/") + "/v1"
	client.client = server.Client()
	if _, err := client.GetUser(context.Background(), "user_123"); err == nil {
		t.Fatal("GetUser() accepted malformed primary email")
	}
}

func signToken(t *testing.T, key *rsa.PrivateKey, keyID string, claims map[string]any) string {
	t.Helper()
	header, err := json.Marshal(map[string]string{"alg": "RS256", "kid": keyID, "typ": "JWT"})
	if err != nil {
		t.Fatal(err)
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	unsigned := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payload)
	digest := sha256.Sum256([]byte(unsigned))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return unsigned + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func splitToken(t *testing.T, token string) (string, string, string) {
	t.Helper()
	parts := [3]string{}
	for i := 0; i < 2; i++ {
		dot := -1
		for j := 0; j < len(token); j++ {
			if token[j] == '.' {
				dot = j
				break
			}
		}
		if dot < 0 {
			t.Fatal("invalid test token")
		}
		parts[i], token = token[:dot], token[dot+1:]
	}
	parts[2] = token
	return parts[0], parts[1], parts[2]
}
