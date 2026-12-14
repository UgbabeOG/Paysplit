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
}

func TestEnsurePaySplitFlowCreatesThenReusesValidatedFlow(t *testing.T) {
	created := false
	createCalls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk_test" {
			t.Errorf("Authorization = %q", r.Header.Get("Authorization"))
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/flows":
			if created {
				_, _ = w.Write([]byte(`[{
					"name":"PaySplit NIN Verification","id":"vf_paysplit1","status":"active","sandbox":false,
					"id_types":["nin"],"rules":{"allow_transposed_names":true,"accept_score":0.9,"review_score":0.6,"fields":[
						{"field":"first_name","match":"exact_ci","source":"business","required":true},
						{"field":"last_name","match":"exact_ci","source":"business","required":true}
					]},"selfie_required":true,"liveness_required":true,"selfie_threshold":85,"liveness_threshold":90
				}]`))
				return
			}
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/flows":
			createCalls++
			var payload hostedFlowRequest
			if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
				t.Fatal(err)
			}
			if payload.Name != paySplitFlowName || len(payload.IDTypes) != 1 || payload.IDTypes[0] != "nin" ||
				!payload.Rules.AllowTransposedNames || payload.Rules.AcceptScore != 0.9 ||
				payload.Rules.ReviewScore != 0.6 || !payload.SelfieRequired || !payload.LivenessRequired ||
				payload.SelfieThreshold != 85 || payload.LivenessThreshold != 90 ||
				payload.RedirectURL != "https://paysplit.example/kyc" {
				t.Errorf("unexpected flow request payload: %+v", payload)
			}
			created = true
			_, _ = w.Write([]byte(`{"id":"vf_paysplit1"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	provisioner, err := NewFlowProvisioner("sk_test", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		flowID, err := provisioner.EnsurePaySplitFlow(context.Background(), "https://paysplit.example/kyc")
		if err != nil {
			t.Fatal(err)
		}
		if flowID != "vf_paysplit1" {
			t.Fatalf("flow ID = %q, want vf_paysplit1", flowID)
		}
	}
	if createCalls != 1 {
		t.Fatalf("flow creation calls = %d, want 1", createCalls)
	}
}

func TestEnsurePaySplitFlowRejectsInvalidExistingFlowWithoutCreatingDuplicate(t *testing.T) {
	createCalls := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			createCalls++
			t.Error("attempted to create a duplicate PaySplit flow")
			return
		}
		_, _ = w.Write([]byte(`[{
			"name":"PaySplit NIN Verification","id":"vf_paysplit1","status":"inactive","sandbox":false,
			"id_types":["nin"],"rules":{"fields":[]},"selfie_required":false,"liveness_required":false
		}]`))
	}))
	defer server.Close()

	provisioner, err := NewFlowProvisioner("sk_test", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provisioner.EnsurePaySplitFlow(context.Background(), ""); err == nil {
		t.Fatal("inactive existing flow was accepted")
	}
	if createCalls != 0 {
		t.Fatalf("flow creation calls = %d, want 0", createCalls)
	}
}

func TestEnsurePaySplitFlowRejectsUnsafeRedirect(t *testing.T) {
	provisioner, err := NewFlowProvisioner("sk_test", "https://api.sandbox.ninja.boucloud.io")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provisioner.EnsurePaySplitFlow(context.Background(), "http://evil.example/"); err == nil {
		t.Fatal("unsafe redirect URL was accepted")
	}
}

func TestEnsurePaySplitFlowRejectsMalformedCreatedFlowID(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_, _ = w.Write([]byte(`[]`))
			return
		}
		_, _ = w.Write([]byte(`{"id":"not-a-flow-id"}`))
	}))
	defer server.Close()

	provisioner, err := NewFlowProvisioner("sk_test", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provisioner.EnsurePaySplitFlow(context.Background(), ""); err == nil ||
		strings.Contains(err.Error(), "sk_test") {
		t.Fatalf("malformed flow response error = %v", err)
	}
}

func TestEnsurePaySplitFlowIdentifiesForbiddenRequest(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet {
			_, _ = w.Write([]byte(`[]`))
			return
		}
		w.WriteHeader(http.StatusForbidden)
		_, _ = w.Write([]byte(`{"type":"flow_creation_forbidden","code":"403","message":"do not include this response text"}`))
	}))
	defer server.Close()

	provisioner, err := NewFlowProvisioner("sk_test", server.URL)
	if err != nil {
		t.Fatal(err)
	}
	_, err = provisioner.EnsurePaySplitFlow(context.Background(), "")
	if err == nil || !strings.Contains(err.Error(), "POST /api/flows failed with status 403") ||
		!strings.Contains(err.Error(), "type=flow_creation_forbidden") ||
		strings.Contains(err.Error(), "do not include this response text") {
		t.Fatalf("provisioning error = %v, want the forbidden create-flow endpoint", err)
	}
}
