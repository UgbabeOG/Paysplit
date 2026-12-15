package config

import (
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	AppEnv                string
	Port                  string
	DatabaseURL           string
	CORSOrigin            string
	SessionSecret         string
	ClerkSecretKey        string
	ClerkIssuer           string
	ClerkJWKSURL          string
	ClerkAudience         string
	ClerkPublishableKey   string
	NinjaAPIKey           string
	NinjaFlowID           string
	NinjaBaseURL          string
	PaystackKey           string
	PaystackWebhookSecret string
	PaystackMode          string
	PaystackBaseURL       string
	PaystackPublicKey     string
	MonnifyAPIKey         string
	MonnifySecretKey      string
	MonnifyContractCode   string
	MonnifyBaseURL        string
	KYCEncryptionKey      string
	KYCHMACKey            string
	ResendAPIKey          string
	ResendFromEmail       string
	AppURL                string
	AdminPasscode         string
	DevAdminBootstrap     bool
	WorkerInterval        time.Duration
}

func Load() (Config, error) {
	workerMs := 15000
	if rawMs := strings.TrimSpace(os.Getenv("WORKER_INTERVAL_MS")); rawMs != "" {
		parsedMs, err := strconv.Atoi(rawMs)
		if err != nil || parsedMs < 1000 || parsedMs > 300000 {
			return Config{}, fmt.Errorf("WORKER_INTERVAL_MS must be between 1000 and 300000")
		}
		workerMs = parsedMs
	}

	paystackKey := strings.TrimSpace(os.Getenv("PAYSTACK_SECRET_KEY"))
	paystackWebhook := strings.TrimSpace(os.Getenv("PAYSTACK_WEBHOOK_SECRET"))
	if paystackWebhook == "" {
		paystackWebhook = paystackKey
	}
	paystackMode := strings.ToLower(strings.TrimSpace(os.Getenv("PAYSTACK_MODE")))
	paystackBaseURL := strings.TrimSpace(os.Getenv("PAYSTACK_BASE_URL"))
	if paystackBaseURL == "" {
		paystackBaseURL = "https://api.paystack.co"
	}
	paystackPublicKey := strings.TrimSpace(os.Getenv("PAYSTACK_PUBLIC_KEY"))

	monnifyAPIKey := strings.TrimSpace(os.Getenv("MONNIFY_API_KEY"))
	monnifySecretKey := strings.TrimSpace(os.Getenv("MONNIFY_SECRET_KEY"))
	monnifyContractCode := strings.TrimSpace(os.Getenv("MONNIFY_CONTRACT_CODE"))
	monnifyBaseURL := strings.TrimSpace(os.Getenv("MONNIFY_BASE_URL"))
	if monnifyBaseURL == "" {
		monnifyBaseURL = "https://sandbox.monnify.com"
	}

	sessionSecret := strings.TrimSpace(os.Getenv("SESSION_SECRET"))
	appEnv := value("APP_ENV", "development")
	ninjaBaseURL := envFirst("NINJA_BASE_URL", "NINJA_API_BASE_URL")
	if ninjaBaseURL == "" {
		ninjaBaseURL = "https://api.sandbox.ninja.boucloud.io"
		if appEnv == "production" {
			ninjaBaseURL = "https://api.ninja.boucloud.io"
		}
	}

	cfg := Config{
		AppEnv:                appEnv,
		Port:                  value("PORT", "8080"),
		DatabaseURL:           strings.TrimSpace(os.Getenv("DATABASE_URL")),
		CORSOrigin:            value("CORS_ORIGIN", "http://localhost:3000"),
		SessionSecret:         sessionSecret,
		ClerkSecretKey:        strings.TrimSpace(os.Getenv("CLERK_SECRET_KEY")),
		ClerkIssuer:           strings.TrimSpace(os.Getenv("CLERK_ISSUER")),
		ClerkJWKSURL:          strings.TrimSpace(os.Getenv("CLERK_JWKS_URL")),
		ClerkAudience:         strings.TrimSpace(os.Getenv("CLERK_AUDIENCE")),
		ClerkPublishableKey:   strings.TrimSpace(os.Getenv("VITE_CLERK_PUBLISHABLE_KEY")),
		NinjaAPIKey:           envFirst("NINJA_API_KEY", "NINJA_API_SECRET_KEY"),
		NinjaFlowID:           strings.TrimSpace(os.Getenv("NINJA_FLOW_ID")),
		NinjaBaseURL:          ninjaBaseURL,
		PaystackKey:           paystackKey,
		PaystackWebhookSecret: paystackWebhook,
		PaystackMode:          paystackMode,
		PaystackBaseURL:       paystackBaseURL,
		PaystackPublicKey:     paystackPublicKey,
		MonnifyAPIKey:         monnifyAPIKey,
		MonnifySecretKey:      monnifySecretKey,
		MonnifyContractCode:   monnifyContractCode,
		MonnifyBaseURL:        monnifyBaseURL,
		KYCEncryptionKey:      strings.TrimSpace(os.Getenv("KYC_ENCRYPTION_KEY")),
		KYCHMACKey:            strings.TrimSpace(os.Getenv("KYC_HMAC_KEY")),
		ResendAPIKey:          strings.TrimSpace(os.Getenv("RESEND_API_KEY")),
		ResendFromEmail:       value("RESEND_FROM_EMAIL", "PaySplit <onboarding@resend.dev>"),
		AppURL:                strings.TrimSpace(os.Getenv("APP_URL")),
		AdminPasscode:         strings.TrimSpace(os.Getenv("ADMIN_PASSCODE")),
		DevAdminBootstrap:     strings.EqualFold(strings.TrimSpace(os.Getenv("DEV_ADMIN_BOOTSTRAP")), "true"),
		WorkerInterval:        time.Duration(workerMs) * time.Millisecond,
	}
	if cfg.DatabaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required; the Go API does not fall back to an in-memory or local database")
	}
	if cfg.AppEnv != "development" && cfg.AppEnv != "test" && cfg.AppEnv != "production" {
		return Config{}, fmt.Errorf("APP_ENV must be development, test, or production")
	}
	if (cfg.ClerkIssuer == "") != (cfg.ClerkJWKSURL == "") {
		return Config{}, fmt.Errorf("CLERK_ISSUER and CLERK_JWKS_URL must be configured together")
	}
	// Paystack mode/base URL validation. The mode defaults from the secret-key
	// prefix when PAYSTACK_MODE is unset so existing deployments keep working.
	if cfg.PaystackMode == "" {
		switch {
		case strings.HasPrefix(cfg.PaystackKey, "sk_live_"):
			cfg.PaystackMode = "live"
		default:
			cfg.PaystackMode = "test"
		}
	}
	if cfg.PaystackMode != "test" && cfg.PaystackMode != "live" {
		return Config{}, fmt.Errorf("PAYSTACK_MODE must be \"test\" or \"live\"")
	}
	if cfg.PaystackKey != "" {
		if cfg.PaystackMode == "test" && !strings.HasPrefix(cfg.PaystackKey, "sk_test_") {
			return Config{}, fmt.Errorf("PAYSTACK_MODE=test requires a PAYSTACK_SECRET_KEY beginning with sk_test_")
		}
		if cfg.PaystackMode == "live" && !strings.HasPrefix(cfg.PaystackKey, "sk_live_") {
			return Config{}, fmt.Errorf("PAYSTACK_MODE=live requires a PAYSTACK_SECRET_KEY beginning with sk_live_")
		}
	}
	if cfg.PaystackPublicKey != "" {
		if cfg.PaystackMode == "test" && !strings.HasPrefix(cfg.PaystackPublicKey, "pk_test_") {
			return Config{}, fmt.Errorf("PAYSTACK_MODE=test requires a PAYSTACK_PUBLIC_KEY beginning with pk_test_")
		}
		if cfg.PaystackMode == "live" && !strings.HasPrefix(cfg.PaystackPublicKey, "pk_live_") {
			return Config{}, fmt.Errorf("PAYSTACK_MODE=live requires a PAYSTACK_PUBLIC_KEY beginning with pk_live_")
		}
	}
	paystackURL, err := url.Parse(cfg.PaystackBaseURL)
	if err != nil || paystackURL.Host == "" || paystackURL.User != nil {
		return Config{}, fmt.Errorf("PAYSTACK_BASE_URL must be a valid absolute URL")
	}
	isLocalHost := paystackURL.Hostname() == "localhost" || paystackURL.Hostname() == "127.0.0.1"
	if paystackURL.Scheme != "https" && !isLocalHost {
		return Config{}, fmt.Errorf("PAYSTACK_BASE_URL must use HTTPS")
	}
	if cfg.ClerkAudience != "" && cfg.ClerkIssuer == "" {
		return Config{}, fmt.Errorf("CLERK_AUDIENCE requires Clerk issuer and JWKS configuration")
	}
	origin, err := url.ParseRequestURI(cfg.CORSOrigin)
	if err != nil {
		return Config{}, fmt.Errorf("CORS_ORIGIN must be an absolute origin: %w", err)
	}
	if (origin.Scheme != "http" && origin.Scheme != "https") || origin.Host == "" ||
		origin.User != nil || (origin.Path != "" && origin.Path != "/") || origin.RawQuery != "" || origin.Fragment != "" {
		return Config{}, fmt.Errorf("CORS_ORIGIN must contain only an HTTP(S) scheme and host")
	}
	port, err := strconv.Atoi(cfg.Port)
	if err != nil || port < 1 || port > 65535 {
		return Config{}, fmt.Errorf("PORT must be a valid TCP port")
	}
	if cfg.AppEnv == "production" {
		if os.Getenv("CORS_ORIGIN") == "" {
			return Config{}, fmt.Errorf("CORS_ORIGIN must be explicitly configured in production")
		}
		if origin.Scheme != "https" {
			return Config{}, fmt.Errorf("CORS_ORIGIN must use HTTPS in production")
		}
		required := map[string]string{
			"CLERK_ISSUER":               cfg.ClerkIssuer,
			"CLERK_JWKS_URL":             cfg.ClerkJWKSURL,
			"CLERK_SECRET_KEY":           cfg.ClerkSecretKey,
			"VITE_CLERK_PUBLISHABLE_KEY": cfg.ClerkPublishableKey,
			"NINJA_API_KEY":              cfg.NinjaAPIKey,
			"MONNIFY_API_KEY":            cfg.MonnifyAPIKey,
			"MONNIFY_SECRET_KEY":         cfg.MonnifySecretKey,
			"MONNIFY_CONTRACT_CODE":      cfg.MonnifyContractCode,
			"KYC_ENCRYPTION_KEY":         cfg.KYCEncryptionKey,
			"KYC_HMAC_KEY":               cfg.KYCHMACKey,
			"RESEND_API_KEY":             cfg.ResendAPIKey,
			"SESSION_SECRET":             cfg.SessionSecret,
			"ADMIN_PASSCODE":             cfg.AdminPasscode,
		}
		var missing []string
		for name, current := range required {
			if current == "" {
				missing = append(missing, name)
			}
		}
		if len(missing) > 0 {
			return Config{}, fmt.Errorf("production configuration is incomplete; missing: %s", strings.Join(missing, ", "))
		}
		if len(cfg.AdminPasscode) < 32 {
			return Config{}, fmt.Errorf("ADMIN_PASSCODE must contain at least 32 characters in production")
		}
		if !isHTTPSURL(cfg.ClerkIssuer) || !isHTTPSURL(cfg.ClerkJWKSURL) {
			return Config{}, fmt.Errorf("CLERK_ISSUER and CLERK_JWKS_URL must be HTTPS URLs in production")
		}
		if !isLiveNinjaURL(cfg.NinjaBaseURL) {
			return Config{}, fmt.Errorf("NINJA_BASE_URL must use the live Ninja HTTPS endpoint in production")
		}
		if key, ok := decodeKey(cfg.KYCEncryptionKey); !ok || len(key) != 32 {
			return Config{}, fmt.Errorf("KYC_ENCRYPTION_KEY must be 32 bytes encoded as hex or base64")
		}
		if key, ok := decodeKey(cfg.KYCHMACKey); !ok || len(key) < 32 {
			return Config{}, fmt.Errorf("KYC_HMAC_KEY must be at least 32 bytes encoded as hex or base64")
		}
		if len(cfg.SessionSecret) < 32 {
			return Config{}, fmt.Errorf("SESSION_SECRET must contain at least 32 characters in production")
		}
	}

	if cfg.SessionSecret == "" {
		if cfg.AppEnv == "production" {
			return Config{}, fmt.Errorf("SESSION_SECRET is required in production")
		}
		// Ephemeral CSPRNG fallback for non-production local sessions / admin portal signing
		buf := make([]byte, 32)
		if _, err := rand.Read(buf); err != nil {
			return Config{}, fmt.Errorf("generate session secret: %w", err)
		}
		cfg.SessionSecret = hex.EncodeToString(buf)
	}

	return cfg, nil
}

func envFirst(names ...string) string {
	for _, name := range names {
		if value := strings.TrimSpace(os.Getenv(name)); value != "" {
			return value
		}
	}
	return ""
}

func isHTTPSURL(raw string) bool {
	parsed, err := url.ParseRequestURI(raw)
	return err == nil && parsed.Scheme == "https" && parsed.Host != "" && parsed.User == nil
}

func isLiveNinjaURL(raw string) bool {
	parsed, err := url.ParseRequestURI(raw)
	return err == nil && parsed.Scheme == "https" && parsed.Host == "api.ninja.boucloud.io" &&
		parsed.User == nil && parsed.Path == "" && parsed.RawQuery == "" && parsed.Fragment == ""
}

func decodeKey(raw string) ([]byte, bool) {
	if decoded, err := hex.DecodeString(raw); err == nil {
		return decoded, true
	}
	decoded, err := base64.StdEncoding.DecodeString(raw)
	if err == nil {
		return decoded, true
	}
	decoded, err = base64.RawStdEncoding.DecodeString(raw)
	return decoded, err == nil
}

func value(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}
