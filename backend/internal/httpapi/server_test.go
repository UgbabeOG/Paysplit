package httpapi

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	kystore "github.com/UgbabeOG/Paysplit/backend/internal/kyc"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/monnify"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/ninja"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
)

type testClerkDirectory struct{}

func (testClerkDirectory) GetUser(context.Context, string) (auth.ClerkUser, error) {
	return auth.ClerkUser{}, nil
}

func TestHealthIsLiveWithoutDatabase(t *testing.T) {
	server := New(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	request := httptest.NewRequest(http.MethodGet, "/health", nil)
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"status":"ok"`) {
		t.Fatalf("health response = %d %q, want 200 ok", response.Code, response.Body.String())
	}
}

func TestProtectedProfileRequiresBearerToken(t *testing.T) {
	verifier, err := auth.NewVerifier("https://issuer.example.test", "", "https://issuer.example.test/.well-known/jwks.json")
	if err != nil {
		t.Fatal(err)
	}
	server := NewWithAuth(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)), verifier, "pk_test", nil, nil)
	request := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusUnauthorized || !strings.Contains(response.Body.String(), "Authentication required") {
		t.Fatalf("profile response = %d %q, want 401 authentication required", response.Code, response.Body.String())
	}
}

func TestAuthConfigDoesNotReportUnsupportedProvidersAsConfigured(t *testing.T) {
	verifier, err := auth.NewVerifier("https://issuer.example.test", "", "https://issuer.example.test/.well-known/jwks.json")
	if err != nil {
		t.Fatal(err)
	}
	server := NewWithAuth(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)), verifier, "pk_test", testClerkDirectory{}, nil)
	request := httptest.NewRequest(http.MethodGet, "/api/v1/auth/config", nil)
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"authMode":"clerk"`) ||
		!strings.Contains(response.Body.String(), `"monnifyConfigured":false`) {
		t.Fatalf("auth config response = %d %q", response.Code, response.Body.String())
	}
}

func TestCORSRejectsUnconfiguredOrigin(t *testing.T) {
	server := New(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	request := httptest.NewRequest(http.MethodGet, "/health", nil)
	request.Header.Set("Origin", "https://attacker.example")
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusForbidden {
		t.Fatalf("CORS response status = %d, want 403", response.Code)
	}
}

func TestAuthConfigLocalModeAndUserAdminJWTIsolation(t *testing.T) {
	secret := strings.Repeat("s", 40)
	server := New(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	server.ConfigureRuntime(RuntimeOptions{
		SessionSecret:     secret,
		AdminPasscode:     "AdminPasscode123!",
		DevAdminBootstrap: false,
		AppEnv:            "test",
	})

	cfgReq := httptest.NewRequest(http.MethodGet, "/api/v1/auth/config", nil)
	cfgRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(cfgRes, cfgReq)
	if cfgRes.Code != http.StatusOK || !strings.Contains(cfgRes.Body.String(), `"authMode":"local"`) {
		t.Fatalf("local auth/config = %d %q", cfgRes.Code, cfgRes.Body.String())
	}

	localRegisterReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/register", strings.NewReader(`{}`))
	localRegisterRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(localRegisterRes, localRegisterReq)
	if localRegisterRes.Code != http.StatusBadRequest {
		t.Fatalf("local registration = %d, want request validation response 400", localRegisterRes.Code)
	}

	userToken, err := security.SignJWT(security.SessionClaims{
		Subject:      "11111111-1111-4111-8111-111111111111",
		Email:        "user@example.com",
		Role:         "user",
		TokenVersion: 1,
	}, secret, 60_000_000_000)
	if err != nil {
		t.Fatal(err)
	}
	adminToken, err := security.SignJWT(security.SessionClaims{
		Subject:      "env-admin",
		Email:        "admin@paysplit.local",
		Role:         "admin",
		TokenVersion: 1,
	}, secret, 60_000_000_000)
	if err != nil {
		t.Fatal(err)
	}

	// User token rejected on admin endpoints
	admReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/overview", nil)
	admReq.Header.Set("Authorization", "Bearer "+userToken)
	admRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(admRes, admReq)
	if admRes.Code != http.StatusUnauthorized {
		t.Fatalf("user token on admin route = %d, want 401", admRes.Code)
	}

	// Admin token rejected on user endpoints
	usrReq := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	usrReq.Header.Set("Authorization", "Bearer "+adminToken)
	usrRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(usrRes, usrReq)
	if usrRes.Code != http.StatusForbidden {
		t.Fatalf("admin token on user route = %d, want 403", usrRes.Code)
	}

	// Env-admin profile works without DB and validates UUID path params on admin endpoints
	meReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/me", nil)
	meReq.Header.Set("Authorization", "Bearer "+adminToken)
	meRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(meRes, meReq)
	if meRes.Code != http.StatusOK || !strings.Contains(meRes.Body.String(), `"managedByEnv":true`) {
		t.Fatalf("admin/me response = %d %q", meRes.Code, meRes.Body.String())
	}

	badUUIDReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/users/not-a-uuid", nil)
	badUUIDReq.Header.Set("Authorization", "Bearer "+adminToken)
	badUUIDRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(badUUIDRes, badUUIDReq)
	if badUUIDRes.Code != http.StatusBadRequest {
		t.Fatalf("invalid user UUID status = %d, want 400", badUUIDRes.Code)
	}
}

func TestClerkModeRejectsLocalAuthEndpointsAndTokens(t *testing.T) {
	verifier, err := auth.NewVerifier("https://issuer.example.test", "", "https://issuer.example.test/.well-known/jwks.json")
	if err != nil {
		t.Fatal(err)
	}
	secret := strings.Repeat("s", 40)
	server := NewWithAuth(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)), verifier, "pk_test", testClerkDirectory{}, nil)
	server.ConfigureRuntime(RuntimeOptions{
		SessionSecret: secret,
		AppEnv:        "production",
	})

	localToken, err := security.SignJWT(security.SessionClaims{
		Subject:      "11111111-1111-4111-8111-111111111111",
		Email:        "unverified@example.test",
		Role:         "user",
		TokenVersion: 1,
	}, secret, time.Minute)
	if err != nil {
		t.Fatal(err)
	}

	for _, path := range []string{
		"/api/v1/auth/register",
		"/api/v1/auth/login",
	} {
		request := httptest.NewRequest(http.MethodPost, path, strings.NewReader(`{}`))
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusForbidden {
			t.Errorf("%s status = %d, want 403", path, response.Code)
		}
	}

	request := httptest.NewRequest(http.MethodGet, "/api/v1/me", nil)
	request.Header.Set("Authorization", "Bearer "+localToken)
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("local JWT on protected profile = %d, want 401", response.Code)
	}
}

func TestWebhooksAndRateLimiterFailClosed(t *testing.T) {
	server := New(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))

	// Monnify webhook without configured client -> 503
	payReq := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/monnify", strings.NewReader(`{"eventType":"SUCCESSFUL_TRANSACTION","eventData":{}}`))
	payRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(payRes, payReq)
	if payRes.Code != http.StatusServiceUnavailable && payRes.Code != http.StatusUnauthorized {
		t.Fatalf("unconfigured Monnify webhook status = %d, want 503 or 401", payRes.Code)
	}

	// Rate limiter enforces 429 after limit exhausted
	for i := 0; i < 40; i++ {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/auth/forgot-password", strings.NewReader(`{}`))
		r.RemoteAddr = "203.0.113.10:1234"
		w := httptest.NewRecorder()
		server.Handler().ServeHTTP(w, r)
	}
	over := httptest.NewRequest(http.MethodPost, "/api/v1/auth/forgot-password", strings.NewReader(`{}`))
	over.RemoteAddr = "203.0.113.10:1234"
	overRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(overRes, over)
	if overRes.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 Too Many Requests after exhaustion, got %d", overRes.Code)
	}
}

func TestTypedNilProviderClientsAreNotConfigured(t *testing.T) {
	// Regression: a typed-nil *monnify.Client passed as the bankProvider
	// interface must not report the provider as configured, and the webhook
	// must fail closed with 503 instead of panicking on the nil client.
	var nilMonnify *monnify.Client
	server := NewWithAuth(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)), nil, "", nil, nilMonnify)
	server.ConfigureRuntime(RuntimeOptions{
		SessionSecret: strings.Repeat("s", 40),
		AppEnv:        "test",
	})
	var nilNinja *ninja.Client
	server.ConfigureKYC(nilNinja, kystore.Secrets{})

	healthReq := httptest.NewRequest(http.MethodGet, "/health", nil)
	healthRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(healthRes, healthReq)
	if healthRes.Code != http.StatusOK ||
		!strings.Contains(healthRes.Body.String(), `"monnifyConfigured":false`) ||
		!strings.Contains(healthRes.Body.String(), `"ninjaConfigured":false`) {
		t.Fatalf("health = %d %q, want providers reported unconfigured", healthRes.Code, healthRes.Body.String())
	}

	webhookReq := httptest.NewRequest(http.MethodPost, "/api/v1/webhooks/monnify", strings.NewReader(`{"eventType":"SUCCESSFUL_TRANSACTION","eventData":{"transactionReference":"ref_1"}}`))
	webhookReq.Header.Set("monnify-signature", "bad_sig")
	webhookRes := httptest.NewRecorder()
	server.Handler().ServeHTTP(webhookRes, webhookReq)
	if webhookRes.Code != http.StatusServiceUnavailable {
		t.Fatalf("webhook with unconfigured provider = %d %q, want 503", webhookRes.Code, webhookRes.Body.String())
	}
}

func TestAdminTestPayInDisabledInProduction(t *testing.T) {
	server := New(nil, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	server.ConfigureRuntime(RuntimeOptions{
		SessionSecret: strings.Repeat("s", 40),
		AppEnv:        "production",
	})

	req := httptest.NewRequest(http.MethodPost, "/api/v1/admin/users/00000000-0000-4000-8000-000000000001/test-payin", strings.NewReader(`{"amountKobo":1000}`))
	req.SetPathValue("id", "00000000-0000-4000-8000-000000000001")
	rec := httptest.NewRecorder()
	server.adminTriggerTestPayIn(rec, req)
	if rec.Code != http.StatusForbidden || !strings.Contains(rec.Body.String(), "TEST_PAYIN_DISABLED") {
		t.Fatalf("production test-payin = %d %q, want 403 TEST_PAYIN_DISABLED", rec.Code, rec.Body.String())
	}
}
