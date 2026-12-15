package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	kystore "github.com/UgbabeOG/Paysplit/backend/internal/kyc"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/monnify"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/ninja"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
)

type Server struct {
	database          *pgxpool.Pool
	origin            string
	logger            *slog.Logger
	auth              *auth.Verifier
	clerkDirectory    auth.UserDirectory
	paystack          bankProvider
	paystackFull      paystackGateway
	ninja             kycProvider
	kycSecrets        kystore.Secrets
	kycSecretsOK      bool
	clerkKey          string
	sessionSecret     string
	adminPasscode     string
	devAdminBootstrap bool
	appEnv            string
	appURL            string
	notifier          *notifications.Service
	splits            *splits.Service

	authLimiter    *rateLimiter
	webhookLimiter *rateLimiter
	apiLimiter     *rateLimiter
	kycLimiter     *rateLimiter
}

type bankProvider interface {
	ListBanks(context.Context) ([]paystack.Bank, error)
	ResolveBankAccount(context.Context, string, string) (paystack.ResolvedAccount, error)
	VerifyWebhookSignature([]byte, string) bool
	VerifyIncomingPayment(context.Context, string) (paystack.VerifiedIncomingPayment, error)
}

type paystackGateway interface {
	bankProvider
	CreateDedicatedAccount(context.Context, paystack.DedicatedAccountInput) (paystack.DedicatedAccountResult, error)
	RequeryDedicatedAccount(context.Context, string, string, string) error
	CreateTransferRecipient(context.Context, paystack.TransferRecipientInput) (paystack.TransferRecipientResult, error)
	InitiateTransfer(context.Context, paystack.InitiateTransferInput) (paystack.TransferResult, error)
	VerifyTransfer(context.Context, string) (paystack.TransferResult, error)
}

type kycProvider interface {
	IsConfigured() bool
	HasHostedFlow() bool
	VerifyNIN(context.Context, string, string, string) (ninja.NINVerification, error)
	GetVerification(context.Context, string) (ninja.Verification, error)
}

type RuntimeOptions struct {
	SessionSecret     string
	AdminPasscode     string
	DevAdminBootstrap bool
	AppEnv            string
	AppURL            string
	PaymentClient     bankProvider
	Notifier          *notifications.Service
	SplitService      *splits.Service
}

func New(database *pgxpool.Pool, origin string, logger *slog.Logger) *Server {
	if logger == nil {
		logger = slog.Default()
	}
	return &Server{
		database:       database,
		origin:         origin,
		logger:         logger,
		authLimiter:    newRateLimiter(time.Minute, 40),
		webhookLimiter: newRateLimiter(time.Minute, 120),
		apiLimiter:     newRateLimiter(time.Minute, 240),
		kycLimiter:     newRateLimiter(time.Minute, 10),
	}
}

func NewWithAuth(database *pgxpool.Pool, origin string, logger *slog.Logger, verifier *auth.Verifier, clerkPublishableKey string, clerkDirectory auth.UserDirectory, paystackClient bankProvider) *Server {
	server := New(database, origin, logger)
	server.auth = verifier
	server.clerkKey = clerkPublishableKey
	server.clerkDirectory = clerkDirectory
	// A typed-nil provider client must not masquerade as a configured
	// provider inside the bankProvider interface.
	if client, ok := paystackClient.(*paystack.Client); ok && client == nil {
		paystackClient = nil
	}
	if client, ok := paystackClient.(*monnify.Client); ok && client == nil {
		paystackClient = nil
	}
	server.paystack = paystackClient
	if full, ok := paystackClient.(paystackGateway); ok {
		server.paystackFull = full
	}
	return server
}

func (s *Server) ConfigureRuntime(opts RuntimeOptions) {
	if opts.SessionSecret != "" {
		s.sessionSecret = opts.SessionSecret
	}
	if opts.AdminPasscode != "" {
		s.adminPasscode = opts.AdminPasscode
	}
	s.devAdminBootstrap = opts.DevAdminBootstrap
	if opts.AppEnv != "" {
		s.appEnv = opts.AppEnv
	}
	if opts.AppURL != "" {
		s.appURL = opts.AppURL
	}
	if opts.PaymentClient != nil {
		// Guard against typed-nil clients masquerading as configured providers.
		nilClient := false
		if client, ok := opts.PaymentClient.(*paystack.Client); ok && client == nil {
			nilClient = true
		}
		if client, ok := opts.PaymentClient.(*monnify.Client); ok && client == nil {
			nilClient = true
		}
		if !nilClient {
			s.paystack = opts.PaymentClient
			if full, ok := opts.PaymentClient.(paystackGateway); ok {
				s.paystackFull = full
			}
		}
	}
	if opts.Notifier != nil {
		s.notifier = opts.Notifier
	}
	if opts.SplitService != nil {
		s.splits = opts.SplitService
	}
}

func (s *Server) ConfigureKYC(provider kycProvider, secrets kystore.Secrets) {
	if client, ok := provider.(*ninja.Client); ok && client == nil {
		provider = nil
	}
	s.ninja = provider
	s.kycSecrets = secrets
	s.kycSecretsOK = secrets.Configured()
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()

	// Health & readiness
	mux.HandleFunc("GET /health", s.health)
	mux.HandleFunc("GET /ready", s.ready)

	// Auth config & local auth endpoints
	mux.HandleFunc("GET /api/v1/auth/config", s.authConfiguration)
	mux.HandleFunc("POST /api/v1/auth/register", s.withRateLimit(s.authLimiter, s.requireLocalAuth(s.registerUser)))
	mux.HandleFunc("POST /api/v1/auth/login", s.withRateLimit(s.authLimiter, s.requireLocalAuth(s.loginUser)))
	mux.HandleFunc("POST /api/v1/auth/logout", s.requireLocalAuth(s.requireAuth(s.logoutUser)))
	mux.HandleFunc("POST /api/v1/auth/verify-email", s.requireLocalAuth(s.requireAuth(s.verifyEmail)))
	mux.HandleFunc("POST /api/v1/auth/resend-verification", s.requireLocalAuth(s.requireAuth(s.resendVerification)))
	mux.HandleFunc("POST /api/v1/auth/forgot-password", s.withRateLimit(s.authLimiter, s.requireLocalAuth(s.forgotPassword)))
	mux.HandleFunc("POST /api/v1/auth/reset-password", s.withRateLimit(s.authLimiter, s.requireLocalAuth(s.resetPassword)))

	// Profile, security & onboarding
	mux.HandleFunc("GET /api/v1/me", s.requireAuth(s.getProfile))
	mux.HandleFunc("PUT /api/v1/me", s.requireAuth(s.updateProfile))
	mux.HandleFunc("PUT /api/v1/me/password", s.requireLocalAuth(s.requireAuth(s.changePassword)))
	mux.HandleFunc("GET /api/v1/me/notification-preferences", s.requireAuth(s.getNotificationPreferences))
	mux.HandleFunc("PUT /api/v1/me/notification-preferences", s.requireAuth(s.updateNotificationPreferences))
	mux.HandleFunc("GET /api/v1/me/export", s.requireAuth(s.exportUserData))
	mux.HandleFunc("GET /api/v1/dashboard", s.requireAuth(s.getDashboard))

	// Salary profile & virtual collection accounts
	mux.HandleFunc("GET /api/v1/salary-profile", s.requireAuth(s.getSalaryProfile))
	mux.HandleFunc("PUT /api/v1/salary-profile", s.requireAuth(s.updateSalaryProfile))
	mux.HandleFunc("GET /api/v1/collection-accounts", s.requireAuth(s.getCollectionAccount))
	mux.HandleFunc("POST /api/v1/collection-accounts", s.requireAuth(s.provisionCollectionAccount))
	mux.HandleFunc("POST /api/v1/collection-accounts/requery", s.requireAuth(s.requeryCollectionAccount))

	// KYC & compliance
	mux.HandleFunc("GET /api/v1/kyc/status", s.requireAuth(s.getKYCStatus))
	mux.HandleFunc("POST /api/v1/kyc/initiate", s.withRateLimit(s.kycLimiter, s.requireAuth(s.initiateKYC)))
	mux.HandleFunc("POST /api/v1/kyc/callback", s.withRateLimit(s.kycLimiter, s.requireAuth(s.callbackKYC)))

	// Beneficiaries & Bank directory
	mux.HandleFunc("GET /api/v1/banks", s.requireAuth(s.listBanks))
	mux.HandleFunc("GET /api/v1/beneficiaries", s.requireAuth(s.listBeneficiaries))
	mux.HandleFunc("GET /api/v1/beneficiaries/{id}", s.requireAuth(s.getBeneficiary))
	mux.HandleFunc("POST /api/v1/beneficiaries/resolve", s.requireAuth(s.resolveBeneficiaryAccount))
	mux.HandleFunc("POST /api/v1/beneficiaries", s.requireAuth(s.createBeneficiary))
	mux.HandleFunc("PUT /api/v1/beneficiaries/{id}", s.requireAuth(s.updateBeneficiary))
	mux.HandleFunc("DELETE /api/v1/beneficiaries/{id}", s.requireAuth(s.deleteBeneficiary))

	// Internal Wallets & Legacy /savings aliases
	mux.HandleFunc("GET /api/v1/wallets", s.requireAuth(s.listWallets))
	mux.HandleFunc("GET /api/v1/wallets/{id}", s.requireAuth(s.getWallet))
	mux.HandleFunc("POST /api/v1/wallets", s.requireAuth(s.createWallet))
	mux.HandleFunc("PUT /api/v1/wallets/{id}", s.requireAuth(s.updateWallet))
	mux.HandleFunc("DELETE /api/v1/wallets/{id}", s.requireAuth(s.deleteWallet))
	mux.HandleFunc("GET /api/v1/wallets/{id}/withdraw-preview", s.requireAuth(s.previewWalletWithdraw))
	mux.HandleFunc("POST /api/v1/wallets/{id}/withdraw-preview", s.requireAuth(s.previewWalletWithdraw))
	mux.HandleFunc("POST /api/v1/wallets/{id}/withdraw", s.requireAuth(s.withdrawWallet))
	mux.HandleFunc("GET /api/v1/savings", s.requireAuth(s.getLegacySavings))
	mux.HandleFunc("PUT /api/v1/savings", s.requireAuth(s.updateLegacySavings))
	mux.HandleFunc("PUT /api/v1/savings/target", s.requireAuth(s.updateLegacySavingsTarget))
	mux.HandleFunc("POST /api/v1/savings/withdraw", s.requireAuth(s.withdrawLegacySavings))
	mux.HandleFunc("GET /api/v1/savings/transactions", s.requireAuth(s.listLegacySavingsTransactions))

	// Split Rules & Execution
	mux.HandleFunc("GET /api/v1/rules", s.requireAuth(s.listRules))
	mux.HandleFunc("GET /api/v1/rules/{id}", s.requireAuth(s.getRule))
	mux.HandleFunc("POST /api/v1/rules", s.requireAuth(s.createRule))
	mux.HandleFunc("PUT /api/v1/rules/{id}", s.requireAuth(s.updateRule))
	mux.HandleFunc("DELETE /api/v1/rules/{id}", s.requireAuth(s.deleteRule))
	mux.HandleFunc("POST /api/v1/allocations/preview", s.requireAuth(s.previewAllocations))
	mux.HandleFunc("GET /api/v1/allocations/eligible", s.requireAuth(s.getAllocationsEligible))
	mux.HandleFunc("POST /api/v1/allocations/run-now", s.requireAuth(s.runNowAllocations))

	// Salary Cycles, Transactions, Receipts, Statements, Notifications & Audit
	mux.HandleFunc("GET /api/v1/salary-cycles", s.requireAuth(s.listSalaryCycles))
	mux.HandleFunc("GET /api/v1/salary-cycles/{id}", s.requireAuth(s.getSalaryCycle))
	mux.HandleFunc("POST /api/v1/salary-cycles/{id}/process", s.requireAuth(s.processSalaryCycle))
	mux.HandleFunc("GET /api/v1/transactions", s.requireAuth(s.listTransactions))
	mux.HandleFunc("GET /api/v1/transactions/{id}", s.requireAuth(s.getTransaction))
	mux.HandleFunc("POST /api/v1/transactions/{id}/reverse", s.requireAuth(s.reverseTransaction))
	mux.HandleFunc("GET /api/v1/transactions/{id}/receipt", s.requireAuth(s.getTransactionReceipt))
	mux.HandleFunc("GET /api/v1/statements", s.requireAuth(s.getStatements))
	mux.HandleFunc("GET /api/v1/notifications", s.requireAuth(s.listNotifications))
	mux.HandleFunc("PUT /api/v1/notifications/{id}/read", s.requireAuth(s.markNotificationRead))
	mux.HandleFunc("POST /api/v1/notifications/{id}/read", s.requireAuth(s.markNotificationRead))
	mux.HandleFunc("PUT /api/v1/notifications/read-all", s.requireAuth(s.markAllNotificationsRead))
	mux.HandleFunc("POST /api/v1/notifications/read-all", s.requireAuth(s.markAllNotificationsRead))
	mux.HandleFunc("GET /api/v1/audit-logs", s.requireAuth(s.listAuditLogs))

	// Isolated Admin Portal
	mux.HandleFunc("GET /api/v1/admin/status", s.adminStatus)
	mux.HandleFunc("POST /api/v1/admin/bootstrap", s.withRateLimit(s.authLimiter, s.adminBootstrap))
	mux.HandleFunc("POST /api/v1/admin/login", s.withRateLimit(s.authLimiter, s.adminLogin))
	mux.HandleFunc("POST /api/v1/admin/logout", s.requireAdmin(s.adminLogout))
	mux.HandleFunc("POST /api/v1/admin/forgot-password", s.withRateLimit(s.authLimiter, s.adminForgotPassword))
	mux.HandleFunc("POST /api/v1/admin/reset-password", s.withRateLimit(s.authLimiter, s.adminResetPassword))
	mux.HandleFunc("GET /api/v1/admin/me", s.requireAdmin(s.adminProfile))
	mux.HandleFunc("PUT /api/v1/admin/me", s.requireAdmin(s.updateAdminProfile))
	mux.HandleFunc("GET /api/v1/admin/overview", s.requireAdmin(s.adminOverview))
	mux.HandleFunc("GET /api/v1/admin/transactions", s.requireAdmin(s.adminTransactions))
	mux.HandleFunc("GET /api/v1/admin/test-runs", s.requireAdmin(s.adminTestRuns))
	mux.HandleFunc("GET /api/v1/admin/users", s.requireAdmin(s.adminListUsers))
	mux.HandleFunc("GET /api/v1/admin/users/{id}", s.requireAdmin(s.adminGetUser))
	mux.HandleFunc("PUT /api/v1/admin/users/{id}/kyc", s.requireAdmin(s.adminUpdateUserKYC))
	mux.HandleFunc("POST /api/v1/admin/users/{id}/kyc", s.requireAdmin(s.adminUpdateUserKYC))
	mux.HandleFunc("POST /api/v1/admin/users/{id}/test-payin", s.requireAdmin(s.adminTriggerTestPayIn))

	// Webhooks
	mux.HandleFunc("POST /api/v1/webhooks/monnify", s.withRateLimit(s.webhookLimiter, s.monnifyWebhook))

	return s.securityHeaders(s.cors(s.requestLog(mux)))
}

func (s *Server) health(w http.ResponseWriter, _ *http.Request) {
	mode := "local"
	if s.clerkAuthEnabled() {
		mode = "clerk"
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":             "ok",
		"timestamp":          time.Now().UTC().Format(time.RFC3339),
		"authMode":           mode,
		"paystackConfigured": s.paystack != nil,
		"monnifyConfigured":  s.paystack != nil,
		"ninjaConfigured":    s.ninja != nil && s.ninja.IsConfigured(),
		"resendConfigured":   s.notifier != nil && s.notifier.IsEmailConfigured(),
	})
}

func (s *Server) ready(w http.ResponseWriter, r *http.Request) {
	if s.database == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.database.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func (s *Server) authConfiguration(w http.ResponseWriter, _ *http.Request) {
	if s.clerkAuthEnabled() {
		writeJSON(w, http.StatusOK, map[string]any{
			"authMode":            "clerk",
			"clerkPublishableKey": s.clerkKey,
			"providers": map[string]any{
				"paystackConfigured": s.paystack != nil,
				"monnifyConfigured":  s.paystack != nil,
				"ninjaConfigured":    s.ninja != nil && s.ninja.IsConfigured(),
				"resendConfigured":   s.notifier != nil && s.notifier.IsEmailConfigured(),
				"databaseMode":       "postgres",
			},
		})
		return
	}
	if s.localAuthEnabled() {
		writeJSON(w, http.StatusOK, map[string]any{
			"authMode":            "local",
			"clerkPublishableKey": "",
			"providers": map[string]any{
				"paystackConfigured": s.paystack != nil,
				"monnifyConfigured":  s.paystack != nil,
				"ninjaConfigured":    s.ninja != nil && s.ninja.IsConfigured(),
				"resendConfigured":   s.notifier != nil && s.notifier.IsEmailConfigured(),
				"databaseMode":       "postgres",
			},
		})
		return
	}
	writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Clerk authentication is not configured"})
}

func (s *Server) cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && origin == s.origin {
			w.Header().Set("Access-Control-Allow-Origin", s.origin)
			w.Header().Add("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS")
		} else if origin != "" {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		if r.Method == http.MethodOptions {
			if origin == "" || origin != s.origin {
				http.Error(w, "origin not allowed", http.StatusForbidden)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("X-Frame-Options", "DENY")
		w.Header().Set("Referrer-Policy", "no-referrer")
		w.Header().Set("Cache-Control", "no-store")
		next.ServeHTTP(w, r)
	})
}

func (s *Server) requestLog(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(recorder, r)
		s.logger.Info("http_request",
			"method", r.Method,
			"path", strings.SplitN(r.URL.Path, "?", 2)[0],
			"status", recorder.status,
			"duration_ms", time.Since(start).Milliseconds(),
		)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (w *statusRecorder) WriteHeader(status int) {
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

type rateLimiter struct {
	mu      sync.Mutex
	window  time.Duration
	maxHits int
	buckets map[string]rateBucket
}

type rateBucket struct {
	count   int
	resetAt time.Time
}

func newRateLimiter(window time.Duration, maxHits int) *rateLimiter {
	return &rateLimiter{
		window:  window,
		maxHits: maxHits,
		buckets: make(map[string]rateBucket),
	}
}

func (l *rateLimiter) allow(key string) bool {
	if l == nil {
		return true
	}
	now := time.Now()
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.buckets) > 10000 {
		for k, b := range l.buckets {
			if now.After(b.resetAt) {
				delete(l.buckets, k)
			}
		}
	}
	b := l.buckets[key]
	if now.After(b.resetAt) {
		l.buckets[key] = rateBucket{count: 1, resetAt: now.Add(l.window)}
		return true
	}
	if b.count >= l.maxHits {
		return false
	}
	b.count++
	l.buckets[key] = b
	return true
}

func (s *Server) withRateLimit(lim *rateLimiter, next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := clientIP(r)
		if !lim.allow(key) {
			writeJSON(w, http.StatusTooManyRequests, map[string]string{"error": "Too many requests. Please wait before trying again."})
			return
		}
		next.ServeHTTP(w, r)
	}
}

func clientIP(r *http.Request) string {
	if xff := strings.TrimSpace(r.Header.Get("X-Forwarded-For")); xff != "" {
		if idx := strings.Index(xff, ","); idx > 0 {
			return strings.TrimSpace(xff[:idx])
		}
		return xff
	}
	if idx := strings.LastIndex(r.RemoteAddr, ":"); idx > 0 {
		return r.RemoteAddr[:idx]
	}
	return r.RemoteAddr
}
