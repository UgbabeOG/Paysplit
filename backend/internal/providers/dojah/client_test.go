package dojah

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNinAndBvnResponsesRequireExplicitEvidence(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("AppId") != "app" || r.Header.Get("Authorization") != "secret" {
			http.Error(w, "missing auth", http.StatusUnauthorized)
			return
		}
		switch r.URL.Path {
		case "/api/v1/kyc/nin/verify":
			_, _ = w.Write([]byte(`{"entity":{"reference_id":"nin-ref","selfie_verification":{"match":true,"confidence_value":92}}}`))
		case "/api/v1/kyc/bvn":
			_, _ = w.Write([]byte(`{"entity":{"reference_id":"bvn-ref","bvn":{"status":true},"first_name":{"status":true},"last_name":{"status":true}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()
	client, err := NewClient("app", "secret", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	nin, err := client.VerifyNinWithSelfie(context.Background(), "12345678901", "base64selfie", 85)
	if err != nil || !nin.Matched || nin.ReferenceID != "nin-ref" {
		t.Fatalf("VerifyNinWithSelfie() = %+v, %v", nin, err)
	}
	bvn, err := client.VerifyBVN(context.Background(), "12345678901", "Ada", "Okafor", "1990-01-01")
	if err != nil || !bvn.Matched || bvn.ReferenceID != "bvn-ref" {
		t.Fatalf("VerifyBVN() = %+v, %v", bvn, err)
	}
}

func TestProviderTimeoutAndMalformedResponsesFailClosed(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"entity":{}}`))
	}))
	client, _ := NewClient("app", "secret", server.URL)
	if _, err := client.VerifyNinWithSelfie(context.Background(), "12345678901", "base64", 85); err == nil {
		t.Fatal("malformed NIN result was accepted")
	}
	server.Close()
	if _, err := client.VerifyBVN(context.Background(), "12345678901", "", "", ""); err == nil {
		t.Fatal("closed provider endpoint was accepted")
	}
}

func TestVerifyBVNWithSelfieEnforcesThreshold(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{"entity":{"reference_id":"bvn-selfie-1","selfie_verification":{"match":true,"confidence_value":72.5}}}`))
	}))
	defer server.Close()

	client, err := NewClient("app", "secret", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	res, err := client.VerifyBVNWithSelfie(context.Background(), "22233344455", "base64img", 80)
	if err != nil {
		t.Fatal(err)
	}
	if res.Matched || res.ProviderCode != "LIVENESS_FAILED" {
		t.Fatalf("expected confidence below threshold to fail liveness, got %+v", res)
	}
}

func TestWebhookSignatureAndStatusParsing(t *testing.T) {
	raw := []byte(`{"reference":"kyc_1","status":"approved"}`)
	secret := "whsec_dojah_test"
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write(raw)
	sig := hex.EncodeToString(mac.Sum(nil))

	if !VerifyWebhookSignature(raw, sig, secret) {
		t.Fatal("valid Dojah webhook signature rejected")
	}
	if VerifyWebhookSignature(raw, sig, "wrong_secret") || VerifyWebhookSignature(append(raw, ' '), sig, secret) {
		t.Fatal("tampered Dojah webhook signature accepted")
	}

	cases := map[string]string{
		"approved":                "verified",
		"rejected":                "rejected",
		"action_required":         "requires_review",
		"reverification_required": "reverification_required",
		"in_progress":             "in_progress",
		"queued":                  "pending",
	}
	for rawStatus, want := range cases {
		if got := ParseWebhookStatus(rawStatus); got != want {
			t.Fatalf("ParseWebhookStatus(%q) = %q, want %q", rawStatus, got, want)
		}
	}
}
