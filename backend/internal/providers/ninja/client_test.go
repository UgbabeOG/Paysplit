package ninja

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCreateVerificationLinkValidatesFlowAndProviderLink(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Header.Get("Authorization") != "Bearer sk_test" {
			t.Errorf("Authorization = %q", r.Header.Get("Authorization"))
		}
		if r.Header.Get("Origin") != "" {
			t.Errorf("server-side request unexpectedly sent Origin")
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/flows":
			_, _ = w.Write([]byte(`[{
				"id":"vf_test1","status":"active","sandbox":false,"id_types":["nin"],
				"rules":{"fields":[
					{"field":"first_name","match":"exact_ci","source":"business","required":true},
					{"field":"last_name","match":"exact","source":"business","required":true}
				]},
				"selfie_required":true,"liveness_required":true,
				"selfie_threshold":85,"liveness_threshold":90
			}]`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/flows/vf_test1/links":
			var payload struct {
				CustomerName string            `json:"customer_name"`
				CustomerRef  string            `json:"customer_ref"`
				Values       map[string]string `json:"values"`
				TTLHours     int               `json:"ttl_hours"`
				SendEmail    bool              `json:"send_email"`
			}
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			if payload.CustomerName != "Ada Okafor" || payload.CustomerRef != "user-1" ||
				payload.Values["first_name"] != "Ada" || payload.Values["last_name"] != "Okafor" ||
				payload.TTLHours != 24 || payload.SendEmail {
				t.Errorf("unexpected link request payload: %+v", payload)
			}
			_, _ = w.Write([]byte(`{"id":"vs_test1","url":"https://www.ninja.ng/kyc/?t=opaque","sandbox":false,"expires_at":"2030-01-02T03:04:05Z"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	client, err := NewClient("sk_test", "vf_test1", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	link, err := client.CreateVerificationLink(context.Background(), "user-1", "Ada", "Okafor")
	if err != nil {
		t.Fatal(err)
	}
	if link.ID != "vs_test1" || link.URL != "https://www.ninja.ng/kyc/?t=opaque" ||
		!link.ExpiresAt.Equal(time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)) || calls != 2 {
		t.Fatalf("CreateVerificationLink() = %+v, calls=%d", link, calls)
	}
}

func TestCreateVerificationLinkRejectsUnsafeOrMisconfiguredFlow(t *testing.T) {
	tests := []struct {
		name string
		body string
	}{
		{
			name: "flow without liveness",
			body: `[{"id":"vf_test1","status":"active","id_types":["nin"],"rules":{"fields":[{"field":"first_name","match":"exact","source":"business","required":true},{"field":"last_name","match":"exact","source":"business","required":true}]},"selfie_required":true,"liveness_required":false,"selfie_threshold":85,"liveness_threshold":90}]`,
		},
		{
			name: "external link",
			body: `[{"id":"vf_test1","status":"active","id_types":["nin"],"rules":{"fields":[{"field":"first_name","match":"exact","source":"business","required":true},{"field":"last_name","match":"exact","source":"business","required":true}]},"selfie_required":true,"liveness_required":true,"selfie_threshold":85,"liveness_threshold":90}]`,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method == http.MethodGet {
					_, _ = w.Write([]byte(tt.body))
					return
				}
				_, _ = w.Write([]byte(`{"id":"vs_test1","url":"https://evil.example/kyc/?t=opaque","expires_at":"2030-01-02T03:04:05Z"}`))
			}))
			defer server.Close()
			client, err := NewClient("sk_test", "vf_test1", server.URL)
			if err != nil {
				t.Fatal(err)
			}
			_, err = client.CreateVerificationLink(context.Background(), "user-1", "Ada", "Okafor")
			if err == nil {
				t.Fatal("unsafe or unsupported flow was accepted")
			}
		})
	}
}

func TestGetVerificationValidatesReferenceAndOutcome(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/verifications/vs_test1" {
			t.Fatalf("path = %q", r.URL.Path)
		}
		_, _ = w.Write([]byte(`{"id":"vs_test1","flow_id":"vf_test1","customer_ref":"user-1","status":"completed","outcome":"verified","face_score":96,"liveness_score":94}`))
	}))
	defer server.Close()
	client, err := NewClient("sk_test", "vf_test1", server.URL)
	if err != nil {
		t.Fatal(err)
	}

	result, err := client.GetVerification(context.Background(), "vs_test1")
	if err != nil {
		t.Fatal(err)
	}
	if result.Outcome != "verified" || result.Status != "completed" ||
		result.FaceScore == nil || *result.FaceScore != 96 ||
		result.LivenessScore == nil || *result.LivenessScore != 94 {
		t.Fatalf("GetVerification() = %+v", result)
	}
	if _, err := client.GetVerification(context.Background(), "vs_test1?x=1"); err == nil {
		t.Fatal("invalid provider reference was accepted")
	}
}

func TestNewClientRequiresCredentialsAndHTTPS(t *testing.T) {
	if _, err := NewClient("", "vf_test1", ""); err != ErrNotConfigured {
		t.Fatalf("NewClient() error = %v, want ErrNotConfigured", err)
	}
	if _, err := NewClient("sk_test", "vf_test1", "http://example.test"); err == nil ||
		!strings.Contains(err.Error(), "HTTPS") {
		t.Fatalf("NewClient() error = %v, want HTTPS requirement", err)
	}
	client, err := NewClient("sk_test", "", "https://api.sandbox.ninja.boucloud.io")
	if err != nil || !client.IsConfigured() || client.HasHostedFlow() {
		t.Fatalf("identity-only client = (%v, %v), want configured without Hosted KYC flow", client, err)
	}
}

func TestVerifyNINUsesServerSideVerifyModeAndValidatesResponse(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls++
		if r.Method != http.MethodPost || r.URL.Path != "/api/identity/identify" {
			t.Errorf("request = %s %s", r.Method, r.URL.Path)
		}
		if r.Header.Get("Authorization") != "Bearer sk_test" || r.Header.Get("Origin") != "" {
			t.Errorf("unexpected auth or origin headers")
		}
		var payload map[string]string
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Fatal(err)
		}
		if payload["idType"] != "nin" || payload["mode"] != "verify" ||
			payload["idNumber"] != "12345678901" || payload["firstName"] != "Ada" ||
			payload["lastName"] != "Okafor" || len(payload) != 5 {
			t.Errorf("unexpected identity verification payload: %#v", payload)
		}
		_, _ = w.Write([]byte(`{"found":true,"verified":true,"score":1,"recommendation":"accept"}`))
	}))
	defer server.Close()

	client, err := NewClient("sk_test", "", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	result, err := client.VerifyNIN(context.Background(), "12345678901", " Ada ", "Okafor")
	if err != nil {
		t.Fatal(err)
	}
	if !result.Found || !result.Verified || result.Recommendation != "accept" ||
		result.Score == nil || *result.Score != 1 || calls != 1 {
		t.Fatalf("VerifyNIN() = %+v, calls=%d", result, calls)
	}
}

func TestVerifyNINMapsNotFoundAndReviewResults(t *testing.T) {
	tests := []struct {
		name               string
		body               string
		wantFound          bool
		wantVerified       bool
		wantRecommendation string
		wantStatus         string
	}{
		{
			name:       "not found",
			body:       `{"found":false,"verified":false,"status":"not_found"}`,
			wantStatus: "not_found",
		},
		{
			name:               "review",
			body:               `{"found":true,"verified":false,"score":0.75,"recommendation":"review"}`,
			wantFound:          true,
			wantRecommendation: "review",
		},
		{
			name:               "reject",
			body:               `{"found":true,"verified":false,"score":0.2,"recommendation":"reject"}`,
			wantFound:          true,
			wantRecommendation: "reject",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				_, _ = w.Write([]byte(tt.body))
			}))
			defer server.Close()
			client, err := NewClient("sk_test", "", server.URL)
			if err != nil {
				t.Fatal(err)
			}
			result, err := client.VerifyNIN(context.Background(), "12345678901", "Ada", "Okafor")
			if err != nil {
				t.Fatal(err)
			}
			if result.Found != tt.wantFound || result.Verified != tt.wantVerified ||
				result.Recommendation != tt.wantRecommendation || result.Status != tt.wantStatus {
				t.Fatalf("VerifyNIN() = %+v", result)
			}
		})
	}
}

func TestVerifyNINRejectsInvalidInputAndMalformedResponses(t *testing.T) {
	var calls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		calls++
		_, _ = w.Write([]byte(`{"found":true,"verified":true,"score":0.2,"recommendation":"reject"}`))
	}))
	defer server.Close()
	client, err := NewClient("sk_test", "", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := client.VerifyNIN(context.Background(), "123", "Ada", "Okafor"); err == nil {
		t.Fatal("invalid NIN was accepted")
	}
	if _, err := client.VerifyNIN(context.Background(), "12345678901", "Ada", "Okafor"); err == nil {
		t.Fatal("inconsistent provider result was accepted")
	}
	if calls != 1 {
		t.Fatalf("provider calls = %d, want only the valid-input request", calls)
	}
}
