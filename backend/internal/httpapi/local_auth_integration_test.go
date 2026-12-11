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

	"github.com/UgbabeOG/Paysplit/backend/internal/database"
)

// TestLocalRegisterLoginFlowAgainstPostgres covers the local (non-Clerk)
// registration path end to end: register provisions the user with
// auth_provider_id "local:<email>", login verifies the scrypt hash, and the
// issued JWT authorizes /api/v1/me. Regression for the NOT NULL
// auth_provider_id constraint that previously made Go registration fail.
func TestLocalRegisterLoginFlowAgainstPostgres(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL local auth integration test")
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
	email := "local-auth-" + suffix + "@example.test"
	providerID := "local:" + email
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanupCancel()
		tx, err := pool.Begin(cleanupCtx)
		if err != nil {
			t.Errorf("begin local auth cleanup: %v", err)
			return
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		for _, stmt := range []string{
			`DELETE FROM auth_tokens WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`,
			`DELETE FROM savings_wallets WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`,
			`DELETE FROM kyc_records WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`,
			`DELETE FROM salary_profiles WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`,
			`DELETE FROM financial_accounts WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`,
			`DELETE FROM audit_logs WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = $1)`,
			`DELETE FROM users WHERE auth_provider_id = $1`,
		} {
			if _, err := tx.Exec(cleanupCtx, stmt, providerID); err != nil {
				t.Errorf("cleanup %q: %v", stmt, err)
			}
		}
		if err := tx.Commit(cleanupCtx); err != nil {
			t.Errorf("commit local auth cleanup: %v", err)
		}
	})

	server := New(pool, "https://app.example.test", slog.New(slog.NewTextHandler(io.Discard, nil)))
	server.ConfigureRuntime(RuntimeOptions{
		SessionSecret: strings.Repeat("s", 40),
		AppEnv:        "test",
	})
	handler := server.Handler()

	do := func(method, path, body, token string) *httptest.ResponseRecorder {
		var reader io.Reader
		if body != "" {
			reader = strings.NewReader(body)
		}
		req := httptest.NewRequest(method, path, reader)
		if body != "" {
			req.Header.Set("Content-Type", "application/json")
		}
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, req)
		return res
	}

	registerBody := fmt.Sprintf(`{"email":%q,"password":"StrongPassword123!","firstName":"Ada","lastName":"Okafor","phone":"+2348012345678","country":"NG"}`, email)
	regRes := do(http.MethodPost, "/api/v1/auth/register", registerBody, "")
	if regRes.Code != http.StatusCreated {
		t.Fatalf("register = %d %s", regRes.Code, regRes.Body.String())
	}
	var reg struct {
		Token string `json:"token"`
		User  struct {
			ID    string `json:"id"`
			Email string `json:"email"`
		} `json:"user"`
	}
	if err := json.Unmarshal(regRes.Body.Bytes(), &reg); err != nil {
		t.Fatal(err)
	}
	if reg.Token == "" || reg.User.Email != email {
		t.Fatalf("register response missing token/user: %s", regRes.Body.String())
	}

	dupRes := do(http.MethodPost, "/api/v1/auth/register", registerBody, "")
	if dupRes.Code != http.StatusConflict {
		t.Fatalf("duplicate register = %d %s, want 409", dupRes.Code, dupRes.Body.String())
	}

	badLogin := do(http.MethodPost, "/api/v1/auth/login", fmt.Sprintf(`{"email":%q,"password":"WrongPassword123!"}`, email), "")
	if badLogin.Code != http.StatusUnauthorized {
		t.Fatalf("login with wrong password = %d %s, want 401", badLogin.Code, badLogin.Body.String())
	}

	loginRes := do(http.MethodPost, "/api/v1/auth/login", fmt.Sprintf(`{"email":%q,"password":"StrongPassword123!"}`, email), "")
	if loginRes.Code != http.StatusOK {
		t.Fatalf("login = %d %s", loginRes.Code, loginRes.Body.String())
	}
	var login struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(loginRes.Body.Bytes(), &login); err != nil {
		t.Fatal(err)
	}
	if login.Token == "" {
		t.Fatalf("login response missing token: %s", loginRes.Body.String())
	}

	meRes := do(http.MethodGet, "/api/v1/me", "", login.Token)
	if meRes.Code != http.StatusOK || !strings.Contains(meRes.Body.String(), email) {
		t.Fatalf("GET /me = %d %s", meRes.Code, meRes.Body.String())
	}
}
