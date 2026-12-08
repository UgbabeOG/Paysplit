package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Server struct {
	database *pgxpool.Pool
	origin   string
	logger   *slog.Logger
	auth     *auth.Verifier
	clerkKey string
}

func New(database *pgxpool.Pool, origin string, logger *slog.Logger) *Server {
	return &Server{database: database, origin: origin, logger: logger}
}

func NewWithAuth(database *pgxpool.Pool, origin string, logger *slog.Logger, verifier *auth.Verifier, clerkPublishableKey string) *Server {
	server := New(database, origin, logger)
	server.auth = verifier
	server.clerkKey = clerkPublishableKey
	return server
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	})
	mux.HandleFunc("GET /ready", s.ready)
	mux.HandleFunc("GET /api/v1/auth/config", s.authConfiguration)
	mux.HandleFunc("GET /api/v1/me", s.requireAuth(s.getProfile))
	mux.HandleFunc("PUT /api/v1/me", s.requireAuth(s.updateProfile))
	mux.HandleFunc("GET /api/v1/salary-profile", s.requireAuth(s.getSalaryProfile))
	mux.HandleFunc("PUT /api/v1/salary-profile", s.requireAuth(s.updateSalaryProfile))
	mux.HandleFunc("GET /api/v1/rules", s.requireAuth(s.listRules))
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
	if s.auth == nil || s.clerkKey == "" {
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
