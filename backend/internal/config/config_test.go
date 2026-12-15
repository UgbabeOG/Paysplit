package config

import (
	"strings"
	"testing"
)

func TestLoadRequiresDatabaseURL(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("DATABASE_URL", "")

	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "DATABASE_URL is required") {
		t.Fatalf("Load() error = %v, want DATABASE_URL requirement", err)
	}
}

func TestLoadSupportsNinjaSecretAndBaseURLAliases(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("DATABASE_URL", "postgres://example:example@localhost:5432/paysplit")
	t.Setenv("NINJA_API_KEY", "")
	t.Setenv("NINJA_API_SECRET_KEY", "sk_test_alias")
	t.Setenv("NINJA_BASE_URL", "")
	t.Setenv("NINJA_API_BASE_URL", "https://api.sandbox.ninja.boucloud.io")

	cfg, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if cfg.NinjaAPIKey != "sk_test_alias" || cfg.NinjaBaseURL != "https://api.sandbox.ninja.boucloud.io" {
		t.Fatalf("Ninja config did not use aliases: key set=%t, base URL=%q",
			cfg.NinjaAPIKey != "", cfg.NinjaBaseURL)
	}
}

func TestLoadProductionRequiresMonnifyCredentials(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("DATABASE_URL", "postgres://example:example@localhost:5432/paysplit")
	t.Setenv("CORS_ORIGIN", "https://app.example.test")
	t.Setenv("CLERK_ISSUER", "https://accounts.example.test")
	t.Setenv("CLERK_JWKS_URL", "https://accounts.example.test/.well-known/jwks.json")
	t.Setenv("CLERK_SECRET_KEY", "sk_test_example")
	t.Setenv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example")
	t.Setenv("NINJA_API_KEY", "sk_test_example")
	t.Setenv("NINJA_FLOW_ID", "vf_test")
	t.Setenv("MONNIFY_API_KEY", "")
	t.Setenv("MONNIFY_SECRET_KEY", "")
	t.Setenv("MONNIFY_CONTRACT_CODE", "")
	t.Setenv("KYC_ENCRYPTION_KEY", strings.Repeat("ab", 32))
	t.Setenv("KYC_HMAC_KEY", strings.Repeat("cd", 32))
	t.Setenv("RESEND_API_KEY", "resend")
	t.Setenv("SESSION_SECRET", strings.Repeat("s", 32))
	t.Setenv("ADMIN_PASSCODE", strings.Repeat("x", 32))

	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "MONNIFY_API_KEY") {
		t.Fatalf("Load() error = %v, want Monnify credentials requirement", err)
	}
}

func TestLoadProductionRequiresSessionSecret(t *testing.T) {
	t.Setenv("APP_ENV", "production")
	t.Setenv("DATABASE_URL", "postgres://example:example@localhost:5432/paysplit")
	t.Setenv("CORS_ORIGIN", "https://app.example.test")
	t.Setenv("CLERK_ISSUER", "https://accounts.example.test")
	t.Setenv("CLERK_JWKS_URL", "https://accounts.example.test/.well-known/jwks.json")
	t.Setenv("CLERK_SECRET_KEY", "sk_test_example")
	t.Setenv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_example")
	t.Setenv("NINJA_API_KEY", "sk_test_example")
	t.Setenv("NINJA_FLOW_ID", "vf_test")
	t.Setenv("PAYSTACK_SECRET_KEY", "sk_test_example")
	t.Setenv("MONNIFY_API_KEY", "MK_TEST_example")
	t.Setenv("MONNIFY_SECRET_KEY", "monnify-test-secret")
	t.Setenv("MONNIFY_CONTRACT_CODE", "TESTCONTRACT1")
	t.Setenv("KYC_ENCRYPTION_KEY", strings.Repeat("ab", 32))
	t.Setenv("KYC_HMAC_KEY", strings.Repeat("cd", 32))
	t.Setenv("RESEND_API_KEY", "resend")
	t.Setenv("ADMIN_PASSCODE", strings.Repeat("x", 32))
	t.Setenv("SESSION_SECRET", "")

	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "SESSION_SECRET") {
		t.Fatalf("Load() error = %v, want SESSION_SECRET requirement", err)
	}
}

func TestLoadRejectsNonOriginCORSValue(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("DATABASE_URL", "postgres://example:example@localhost:5432/paysplit")
	t.Setenv("CORS_ORIGIN", "https://example.com/untrusted-path")

	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "CORS_ORIGIN") {
		t.Fatalf("Load() error = %v, want invalid origin rejected", err)
	}
}

func TestLoadRejectsPartialClerkConfiguration(t *testing.T) {
	t.Setenv("APP_ENV", "development")
	t.Setenv("DATABASE_URL", "postgres://example:example@localhost:5432/paysplit")
	t.Setenv("CLERK_ISSUER", "https://issuer.example.test")
	t.Setenv("CLERK_JWKS_URL", "")

	_, err := Load()
	if err == nil || !strings.Contains(err.Error(), "must be configured together") {
		t.Fatalf("Load() error = %v, want partial Clerk configuration rejected", err)
	}
}
