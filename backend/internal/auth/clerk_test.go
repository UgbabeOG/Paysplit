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
