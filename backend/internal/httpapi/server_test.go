package httpapi

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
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
		!strings.Contains(response.Body.String(), `"paystackConfigured":false`) {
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
