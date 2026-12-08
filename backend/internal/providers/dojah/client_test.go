package dojah

import (
	"context"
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
