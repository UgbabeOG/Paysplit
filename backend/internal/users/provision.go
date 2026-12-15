package users

import (
	"context"
	"errors"
	"fmt"
	"strings"

	"github.com/UgbabeOG/Paysplit/backend/internal/auth"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

var ErrAuthProviderCollision = errors.New("authentication provider ID belongs to another provider")

func ProvisionClerkUser(ctx context.Context, database *pgxpool.Pool, clerkUser auth.ClerkUser) (string, error) {
	clerkUser.ID = strings.TrimSpace(clerkUser.ID)
	clerkUser.Email = strings.ToLower(strings.TrimSpace(clerkUser.Email))
	if clerkUser.ID == "" || clerkUser.Email == "" {
		return "", errors.New("Clerk user ID and primary email are required")
	}

	tx, err := database.Begin(ctx)
	if err != nil {
		return "", fmt.Errorf("begin Clerk user provisioning: %w", err)
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var userID string
	// The PaySplit database profile is authoritative for editable fields
	// (first/last name, phone). Clerk values are only used to populate those
	// fields when they are still empty, so a name the user corrected in their
	// PaySplit profile or KYC form is never overwritten by the auth provider.
	err = tx.QueryRow(ctx, `
		INSERT INTO users (
			auth_provider, auth_provider_id, email, first_name, last_name, phone, email_verified
		)
		VALUES ('clerk', $1, $2, $3, $4, $5, $6)
		ON CONFLICT (auth_provider_id) DO UPDATE SET
			email = EXCLUDED.email,
			first_name = CASE WHEN users.first_name = '' THEN EXCLUDED.first_name ELSE users.first_name END,
			last_name = CASE WHEN users.last_name = '' THEN EXCLUDED.last_name ELSE users.last_name END,
			phone = CASE WHEN users.phone = '' THEN EXCLUDED.phone ELSE users.phone END,
			email_verified = EXCLUDED.email_verified,
			updated_at = NOW()
		WHERE users.auth_provider = 'clerk'
		RETURNING id::text`,
		clerkUser.ID, clerkUser.Email, clerkUser.FirstName, clerkUser.LastName, clerkUser.Phone, clerkUser.EmailVerified,
	).Scan(&userID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return "", ErrAuthProviderCollision
		}
		return "", fmt.Errorf("upsert Clerk user: %w", err)
	}

	for _, statement := range []string{
		`INSERT INTO kyc_records (user_id, status) VALUES ($1, 'unverified') ON CONFLICT (user_id) DO NOTHING`,
		`INSERT INTO salary_profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
		`INSERT INTO savings_wallets (user_id)
		 SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM savings_wallets WHERE user_id = $1)`,
	} {
		if _, err := tx.Exec(ctx, statement, userID); err != nil {
			return "", fmt.Errorf("create Clerk user defaults: %w", err)
		}
	}
	for _, accountType := range []string{
		"collection",
		"savings",
		"allocation_clearing",
		"external_disbursement",
		"external_funding",
	} {
		if _, err := tx.Exec(ctx, `
			INSERT INTO financial_accounts (user_id, account_type, currency)
			VALUES ($1, $2, 'NGN')
			ON CONFLICT (user_id, account_type, currency) DO NOTHING`,
			userID, accountType,
		); err != nil {
			return "", fmt.Errorf("create Clerk user financial accounts: %w", err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return "", fmt.Errorf("commit Clerk user provisioning: %w", err)
	}
	return userID, nil
}
