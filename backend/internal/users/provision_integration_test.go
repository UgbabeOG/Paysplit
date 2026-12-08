package users

import (
	"context"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	"github.com/UgbabeOG/Paysplit/backend/internal/database"
)

func TestProvisionClerkUserIsIdempotentAndDoesNotClaimLocalAccounts(t *testing.T) {
	databaseURL := os.Getenv("TEST_DATABASE_URL")
	if databaseURL == "" {
		t.Skip("set TEST_DATABASE_URL to run PostgreSQL user-provisioning integration test")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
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
	clerkSubject := "user_integration_" + suffix
	localID := "local_collision_" + suffix
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cleanupCancel()
		tx, err := pool.Begin(cleanupCtx)
		if err != nil {
			t.Errorf("begin integration cleanup: %v", err)
			return
		}
		defer func() { _ = tx.Rollback(context.Background()) }()
		if _, err := tx.Exec(cleanupCtx, `
			DELETE FROM financial_accounts
			WHERE user_id IN (SELECT id FROM users WHERE auth_provider_id = ANY($1::text[]))`,
			[]string{clerkSubject, localID},
		); err != nil {
			t.Errorf("delete integration financial accounts: %v", err)
			return
		}
		if _, err := tx.Exec(cleanupCtx, `DELETE FROM users WHERE auth_provider_id = ANY($1::text[])`, []string{clerkSubject, localID}); err != nil {
			t.Errorf("delete integration users: %v", err)
			return
		}
		if err := tx.Commit(cleanupCtx); err != nil {
			t.Errorf("commit integration cleanup: %v", err)
		}
	})
	clerkUser := auth.ClerkUser{
		ID:            clerkSubject,
		Email:         "integration-" + suffix + "@example.test",
		EmailVerified: true,
		FirstName:     "Integration",
		LastName:      "Test",
	}
	firstID, err := ProvisionClerkUser(ctx, pool, clerkUser)
	if err != nil {
		t.Fatal(err)
	}
	secondID, err := ProvisionClerkUser(ctx, pool, clerkUser)
	if err != nil {
		t.Fatal(err)
	}
	if firstID != secondID {
		t.Fatalf("repeated provisioning changed user id: %q != %q", firstID, secondID)
	}

	var defaults, accounts int
	if err := pool.QueryRow(ctx, `
		SELECT
			(SELECT count(*) FROM kyc_records WHERE user_id = $1 AND status = 'unverified') +
			(SELECT count(*) FROM salary_profiles WHERE user_id = $1) +
			(SELECT count(*) FROM savings_wallets WHERE user_id = $1),
			(SELECT count(*) FROM financial_accounts WHERE user_id = $1)`,
		firstID,
	).Scan(&defaults, &accounts); err != nil {
		t.Fatal(err)
	}
	if defaults != 3 || accounts != 5 {
		t.Fatalf("provisioned defaults=%d accounts=%d; want 3 defaults and 5 accounts", defaults, accounts)
	}

	localEmail := "local-" + suffix + "@example.test"
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (auth_provider, auth_provider_id, email)
		VALUES ('local', $1, $2)`,
		localID, localEmail,
	); err != nil {
		t.Fatal(err)
	}
	collision := auth.ClerkUser{ID: localID, Email: "attacker-" + suffix + "@example.test"}
	if _, err := ProvisionClerkUser(ctx, pool, collision); err == nil {
		t.Fatal("provisioning accepted an auth-provider ID already owned by a local account")
	}
	var provider, storedEmail string
	if err := pool.QueryRow(ctx, `SELECT auth_provider, email FROM users WHERE auth_provider_id = $1`, localID).
		Scan(&provider, &storedEmail); err != nil {
		t.Fatal(err)
	}
	if provider != "local" || storedEmail != localEmail {
		t.Fatalf("local account changed during collision: provider=%q email=%q", provider, storedEmail)
	}
}
