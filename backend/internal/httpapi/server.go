package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	kystore "github.com/UgbabeOG/Paysplit/backend/internal/kyc"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/dojah"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Server struct {
	database       *pgxpool.Pool
	origin         string
	logger         *slog.Logger
	auth           *auth.Verifier
	clerkDirectory auth.UserDirectory
	paystack       bankProvider
	dojah          kycProvider
	kycSecrets     kystore.Secrets
	kycSecretsOK   bool
	clerkKey       string
}

type bankProvider interface {
	ListBanks(context.Context) ([]paystack.Bank, error)
	ResolveBankAccount(context.Context, string, string) (paystack.ResolvedAccount, error)
	VerifyWebhookSignature([]byte, string) bool
	VerifyIncomingPayment(context.Context, string) (paystack.VerifiedIncomingPayment, error)
}

type kycProvider interface {
	VerifyNinWithSelfie(context.Context, string, string, float64) (dojah.NinSelfieResult, error)
	VerifyBVN(context.Context, string, string, string, string) (dojah.BvnResult, error)
	VerifyBVNWithSelfie(context.Context, string, string, float64) (dojah.BvnSelfieResult, error)
}

func New(database *pgxpool.Pool, origin string, logger *slog.Logger) *Server {
	return &Server{database: database, origin: origin, logger: logger}
}

func NewWithAuth(database *pgxpool.Pool, origin string, logger *slog.Logger, verifier *auth.Verifier, clerkPublishableKey string, clerkDirectory auth.UserDirectory, paystackClient bankProvider) *Server {
	server := New(database, origin, logger)
	server.auth = verifier
	server.clerkKey = clerkPublishableKey
	server.clerkDirectory = clerkDirectory
	server.paystack = paystackClient
	return server
}

func (s *Server) ConfigureKYC(provider kycProvider, secrets kystore.Secrets) {
	s.dojah = provider
	s.kycSecrets = secrets
	s.kycSecretsOK = secrets.Configured()
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /ready", s.ready)
	mux.HandleFunc("GET /api/v1/auth/config", s.authConfiguration)
	mux.HandleFunc("POST /api/v1/webhooks/payments", s.paystackWebhook)
	mux.HandleFunc("GET /api/v1/banks", s.requireAuth(s.listBanks))
	mux.HandleFunc("GET /api/v1/kyc/status", s.requireAuth(s.getKYCStatus))
	mux.HandleFunc("POST /api/v1/kyc/initiate", s.requireAuth(s.initiateKYC))
	mux.HandleFunc("POST /api/v1/kyc/callback", s.requireAuth(s.callbackKYC))
	mux.HandleFunc("GET /api/v1/beneficiaries", s.requireAuth(s.listBeneficiaries))
	mux.HandleFunc("POST /api/v1/beneficiaries/resolve", s.requireAuth(s.resolveBeneficiaryAccount))
	mux.HandleFunc("POST /api/v1/beneficiaries", s.requireAuth(s.createBeneficiary))
	mux.HandleFunc("PUT /api/v1/beneficiaries/{id}", s.requireAuth(s.updateBeneficiary))
	mux.HandleFunc("DELETE /api/v1/beneficiaries/{id}", s.requireAuth(s.deleteBeneficiary))
	mux.HandleFunc("GET /api/v1/me", s.requireAuth(s.getProfile))
	mux.HandleFunc("PUT /api/v1/me", s.requireAuth(s.updateProfile))
	mux.HandleFunc("GET /api/v1/salary-profile", s.requireAuth(s.getSalaryProfile))
	mux.HandleFunc("PUT /api/v1/salary-profile", s.requireAuth(s.updateSalaryProfile))
	mux.HandleFunc("GET /api/v1/rules", s.requireAuth(s.listRules))
	mux.HandleFunc("POST /api/v1/rules", s.requireAuth(s.createRule))
	mux.HandleFunc("PUT /api/v1/rules/{id}", s.requireAuth(s.updateRule))
	mux.HandleFunc("DELETE /api/v1/rules/{id}", s.requireAuth(s.deleteRule))
	mux.HandleFunc("POST /api/v1/allocations/preview", s.requireAuth(s.previewAllocations))
	return s.securityHeaders(s.cors(s.requestLog(mux)))
}

func (s *Server) ready(w http.ResponseWriter, r *http.Request) {
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	if err := s.database.Ping(ctx); err != nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"status": "not_ready"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ready"})
}

func (s *Server) authConfiguration(w http.ResponseWriter, _ *http.Request) {
	if s.auth == nil || s.clerkKey == "" || s.clerkDirectory == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Clerk authentication is not configured"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"authMode":            "clerk",
		"clerkPublishableKey": s.clerkKey,
		"providers": map[string]any{
			"paystackConfigured": false,
			"dojahConfigured":    false,
			"resendConfigured":   false,
			"databaseMode":       "postgres",
		},
	})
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
