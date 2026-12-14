package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	"github.com/UgbabeOG/Paysplit/backend/internal/config"
	"github.com/UgbabeOG/Paysplit/backend/internal/database"
	"github.com/UgbabeOG/Paysplit/backend/internal/httpapi"
	kystore "github.com/UgbabeOG/Paysplit/backend/internal/kyc"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/ninja"
	"github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
	"github.com/UgbabeOG/Paysplit/backend/internal/splits"
	"github.com/UgbabeOG/Paysplit/backend/internal/worker"
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "healthcheck" {
		if err := healthcheck(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "provision-ninja-flow" {
		if err := provisionNinjaFlow(); err != nil {
			slog.Error("ninja_flow_provisioning_failed", "error", err)
			os.Exit(1)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "worker" {
		if err := runWorker(); err != nil {
			slog.Error("worker_exit", "error", err)
			os.Exit(1)
		}
		return
	}
	if err := run(); err != nil {
		slog.Error("api_exit", "error", err)
		os.Exit(1)
	}
}

func provisionNinjaFlow() error {
	loadDotEnv()
	apiKey := strings.TrimSpace(os.Getenv("NINJA_API_KEY"))
	if apiKey == "" {
		apiKey = strings.TrimSpace(os.Getenv("NINJA_API_SECRET_KEY"))
	}
	if apiKey == "" {
		return errors.New("NINJA_API_KEY is required to provision the Ninja Hosted KYC flow")
	}
	baseURL := strings.TrimSpace(os.Getenv("NINJA_BASE_URL"))
	if baseURL == "" {
		baseURL = strings.TrimSpace(os.Getenv("NINJA_API_BASE_URL"))
	}
	if baseURL == "" {
		if strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "production") {
			baseURL = "https://api.ninja.boucloud.io"
		} else {
			baseURL = "https://api.sandbox.ninja.boucloud.io"
		}
	}
	redirectURL := strings.TrimSpace(os.Getenv("APP_URL"))
	if redirectURL != "" {
		redirectURL = strings.TrimRight(redirectURL, "/") + "/kyc"
	}
	provisioner, err := ninja.NewFlowProvisioner(apiKey, baseURL)
	if err != nil {
		return fmt.Errorf("configure Ninja flow provisioner: %w", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	flowID, err := provisioner.EnsurePaySplitFlow(ctx, redirectURL)
	if err != nil {
		return fmt.Errorf("provision Ninja Hosted KYC flow: %w", err)
	}
	fmt.Printf("NINJA_FLOW_ID=%s\n", flowID)
	return nil
}

func loadDotEnv() {
	file, err := os.Open(".env")
	if err != nil {
		return
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		line = strings.TrimPrefix(line, "export ")
		key, value, found := strings.Cut(line, "=")
		if !found {
			continue
		}
		key = strings.TrimSpace(key)
		if key == "" {
			continue
		}
		if _, exists := os.LookupEnv(key); exists {
			continue
		}
		value = strings.TrimSpace(value)
		if len(value) >= 2 && ((value[0] == '"' && value[len(value)-1] == '"') || (value[0] == '\'' && value[len(value)-1] == '\'')) {
			value = value[1 : len(value)-1]
		}
		_ = os.Setenv(key, value)
	}
}

func run() error {
	loadDotEnv()
	cfg, err := config.Load()
	if err != nil {
		return fmt.Errorf("load configuration: %w", err)
	}
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := database.Migrate(ctx, cfg.DatabaseURL); err != nil {
		return err
	}
	pool, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	var verifier *auth.Verifier
	if cfg.ClerkIssuer != "" {
		verifier, err = auth.NewVerifier(cfg.ClerkIssuer, cfg.ClerkAudience, cfg.ClerkJWKSURL)
		if err != nil {
			return fmt.Errorf("configure Clerk authentication: %w", err)
		}
	}
	var clerkDirectory auth.UserDirectory
	if cfg.ClerkSecretKey != "" {
		clerkDirectory, err = auth.NewClerkClient(cfg.ClerkSecretKey)
		if err != nil {
			return fmt.Errorf("configure Clerk user directory: %w", err)
		}
	}
	var paystackClient *paystack.Client
	if cfg.PaystackKey != "" {
		paystackClient, err = paystack.NewClient(cfg.PaystackKey)
		if err != nil {
			return fmt.Errorf("configure Paystack integration: %w", err)
		}
		paystackClient.SetWebhookSecret(cfg.PaystackWebhookSecret)
	}
	ninjaClient, missingNinjaConfig, err := newNinjaClient(cfg)
	if err != nil {
		return fmt.Errorf("configure Ninja KYC: %w", err)
	}
	if len(missingNinjaConfig) > 0 && (cfg.NinjaAPIKey != "" || cfg.NinjaFlowID != "") {
		logger.Warn("ninja_kyc_unavailable", "missing", missingNinjaConfig)
	}

	notifier := notifications.NewService(pool, cfg.ResendAPIKey, cfg.ResendFromEmail)
	var gateway splits.PaymentGateway
	if paystackClient != nil {
		gateway = paystackClient
	}
	splitService := splits.NewService(pool, gateway, notifier, logger)

	serverAPI := httpapi.NewWithAuth(pool, cfg.CORSOrigin, logger, verifier, cfg.ClerkPublishableKey, clerkDirectory, paystackClient)
	serverAPI.ConfigureRuntime(httpapi.RuntimeOptions{
		SessionSecret:     cfg.SessionSecret,
		AdminPasscode:     cfg.AdminPasscode,
		DevAdminBootstrap: cfg.DevAdminBootstrap,
		AppEnv:            cfg.AppEnv,
		AppURL:            cfg.AppURL,
		PaystackClient:    paystackClient,
		Notifier:          notifier,
		SplitService:      splitService,
	})
	if cfg.KYCEncryptionKey != "" || cfg.KYCHMACKey != "" {
		secrets, err := kystore.NewSecrets(cfg.KYCEncryptionKey, cfg.KYCHMACKey)
		if err != nil {
			return fmt.Errorf("configure KYC encryption: %w", err)
		}
		serverAPI.ConfigureKYC(ninjaClient, secrets)
	} else {
		serverAPI.ConfigureKYC(ninjaClient, kystore.Secrets{})
	}

	workerDone := make(chan struct{})
	if strings.EqualFold(strings.TrimSpace(os.Getenv("PAYSPLIT_DISABLE_INLINE_WORKER")), "true") {
		close(workerDone)
	} else {
		bgWorker := worker.New(pool, splitService, gateway, notifier, logger, cfg.WorkerInterval)
		go func() {
			defer close(workerDone)
			bgWorker.Run(ctx)
		}()
	}

	handler := serverAPI.Handler()
	server := &http.Server{
		Addr:              ":" + cfg.Port,
		Handler:           handler,
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    1 << 20,
	}
	serverErrors := make(chan error, 1)
	go func() {
		logger.Info("api_started", "port", cfg.Port, "environment", cfg.AppEnv)
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serverErrors <- err
		}
	}()

	select {
	case err := <-serverErrors:
		return fmt.Errorf("serve HTTP: %w", err)
	case <-ctx.Done():
	}
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownCtx); err != nil {
		return fmt.Errorf("gracefully shut down HTTP server: %w", err)
	}
	<-workerDone
	return nil
}

func newNinjaClient(cfg config.Config) (*ninja.Client, []string, error) {
	var missing []string
	if cfg.NinjaAPIKey == "" {
		missing = append(missing, "NINJA_API_KEY")
	}
	if cfg.NinjaFlowID == "" {
		missing = append(missing, "NINJA_FLOW_ID")
	}
	if len(missing) > 0 {
		return nil, missing, nil
	}

	client, err := ninja.NewClient(cfg.NinjaAPIKey, cfg.NinjaFlowID, cfg.NinjaBaseURL)
	if err != nil {
		return nil, nil, err
	}
	return client, nil, nil
}

func runWorker() error {
	loadDotEnv()
	cfg, err := config.Load()
	if err != nil {
		return fmt.Errorf("load configuration: %w", err)
	}
	logger := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	if err := database.Migrate(ctx, cfg.DatabaseURL); err != nil {
		return err
	}
	pool, err := database.Open(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	var paystackClient *paystack.Client
	if cfg.PaystackKey != "" {
		paystackClient, err = paystack.NewClient(cfg.PaystackKey)
		if err != nil {
			return fmt.Errorf("configure Paystack integration: %w", err)
		}
		paystackClient.SetWebhookSecret(cfg.PaystackWebhookSecret)
	}
	notifier := notifications.NewService(pool, cfg.ResendAPIKey, cfg.ResendFromEmail)
	var gateway splits.PaymentGateway
	if paystackClient != nil {
		gateway = paystackClient
	}
	splitService := splits.NewService(pool, gateway, notifier, logger)
	bgWorker := worker.New(pool, splitService, gateway, notifier, logger, cfg.WorkerInterval)
	logger.Info("worker_started", "interval", cfg.WorkerInterval.String())
	bgWorker.Run(ctx)
	return nil
}

func healthcheck() error {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	if _, err := strconv.Atoi(port); err != nil {
		return fmt.Errorf("invalid PORT for healthcheck")
	}
	client := &http.Client{Timeout: 2 * time.Second}
	response, err := client.Get("http://127.0.0.1:" + port + "/ready")
	if err != nil {
		return fmt.Errorf("readiness request failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("readiness endpoint returned status %d", response.StatusCode)
	}
	return nil
}
