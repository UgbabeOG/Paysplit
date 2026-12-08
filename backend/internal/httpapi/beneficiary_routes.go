package httpapi

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	paystackprovider "github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
)

var (
	nubanPattern          = regexp.MustCompile(`^\d{10}$`)
	beneficiaryCategories = map[string]struct{}{
		"Family": {}, "Personal": {}, "Rent": {}, "Utilities": {}, "Education": {}, "Bills": {}, "Other": {},
	}
)

type bankOption struct {
	Name string `json:"name"`
	Code string `json:"code"`
}

func (s *Server) listBanks(w http.ResponseWriter, r *http.Request) {
	if s.paystack == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Bank directory is not configured"})
		return
	}
	banks, err := s.paystack.ListBanks(r.Context())
	if err != nil {
		s.logger.Error("bank_directory_read_failed", "error", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to load bank directory"})
		return
	}
	result := make([]bankOption, 0, len(banks))
	for _, bank := range banks {
		result = append(result, bankOption{Name: bank.Name, Code: bank.Code})
	}
	writeJSON(w, http.StatusOK, map[string]any{"banks": result})
}

type resolveBeneficiaryRequest struct {
	AccountNumber string `json:"accountNumber"`
	BankCode      string `json:"bankCode"`
}

func (s *Server) resolveBeneficiaryAccount(w http.ResponseWriter, r *http.Request) {
	var input resolveBeneficiaryRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	input.AccountNumber = strings.TrimSpace(input.AccountNumber)
	input.BankCode = strings.TrimSpace(input.BankCode)
	if !nubanPattern.MatchString(input.AccountNumber) || len(input.BankCode) < 2 || len(input.BankCode) > 20 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid account details for verification"})
		return
	}
	account, bankName, err := s.resolveBankAccount(r, input.AccountNumber, input.BankCode)
	if err != nil {
		s.writeBankResolutionError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"resolved": map[string]string{
		"accountNumber": account.AccountNumber,
		"accountName":   account.AccountName,
		"bankCode":      account.BankCode,
		"bankName":      bankName,
	}})
}

type createBeneficiaryRequest struct {
	Name          string `json:"name"`
	Category      string `json:"category"`
	Relationship  string `json:"relationship"`
	BankCode      string `json:"bankCode"`
	BankName      string `json:"bankName"`
	AccountNumber string `json:"accountNumber"`
	AccountName   string `json:"accountName"`
}

type beneficiaryResponse struct {
	ID               string    `json:"id"`
	Name             string    `json:"name"`
	Category         string    `json:"category"`
	Relationship     string    `json:"relationship"`
	BankCode         string    `json:"bankCode"`
	BankName         string    `json:"bankName"`
	AccountNumber    string    `json:"accountNumber"`
	AccountName      string    `json:"accountName"`
	IsVerified       bool      `json:"isVerified"`
	IsActive         bool      `json:"isActive"`
	LinkedRulesCount int       `json:"linkedRulesCount"`
	CreatedAt        time.Time `json:"createdAt"`
}

func (s *Server) listBeneficiaries(w http.ResponseWriter, r *http.Request) {
	rows, err := s.database.Query(r.Context(), `
		SELECT b.id::text, b.name, b.category, b.relationship, b.bank_code, b.bank_name,
		       b.account_number, b.account_name, b.is_verified, b.is_active, b.created_at,
		       (SELECT COUNT(*) FROM allocation_rules ar WHERE ar.beneficiary_id = b.id AND ar.user_id = b.user_id)
		FROM beneficiaries b
		WHERE b.user_id = $1
		ORDER BY b.created_at DESC, b.id DESC`,
		requestUserID(r),
	)
	if err != nil {
		s.logger.Error("beneficiaries_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load beneficiaries"})
		return
	}
	defer rows.Close()
	result := make([]beneficiaryResponse, 0)
	for rows.Next() {
		var beneficiary beneficiaryResponse
		if err := rows.Scan(
			&beneficiary.ID, &beneficiary.Name, &beneficiary.Category, &beneficiary.Relationship,
			&beneficiary.BankCode, &beneficiary.BankName, &beneficiary.AccountNumber, &beneficiary.AccountName,
			&beneficiary.IsVerified, &beneficiary.IsActive, &beneficiary.CreatedAt, &beneficiary.LinkedRulesCount,
		); err != nil {
			s.logger.Error("beneficiary_decode_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load beneficiaries"})
			return
		}
		result = append(result, beneficiary)
	}
	if err := rows.Err(); err != nil {
		s.logger.Error("beneficiaries_iterate_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load beneficiaries"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"beneficiaries": result})
}

func (s *Server) createBeneficiary(w http.ResponseWriter, r *http.Request) {
	var input createBeneficiaryRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	input.Name = strings.TrimSpace(input.Name)
	input.Category = strings.TrimSpace(input.Category)
	input.Relationship = strings.TrimSpace(input.Relationship)
	input.BankCode = strings.TrimSpace(input.BankCode)
	input.AccountNumber = strings.TrimSpace(input.AccountNumber)
	if input.Category == "" {
		input.Category = "Other"
	}
	if len(input.Name) < 2 || len(input.Name) > 100 || len(input.Relationship) > 60 ||
		len(input.BankCode) < 2 || len(input.BankCode) > 20 || !validBeneficiaryCategory(input.Category) ||
		!nubanPattern.MatchString(input.AccountNumber) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid beneficiary details"})
		return
	}
	account, bankName, err := s.resolveBankAccount(r, input.AccountNumber, input.BankCode)
	if err != nil {
		s.writeBankResolutionError(w, err)
		return
	}
	var beneficiary beneficiaryResponse
	err = s.database.QueryRow(r.Context(), `
		INSERT INTO beneficiaries (
			user_id, name, category, relationship, bank_code, bank_name,
			account_number, account_name, is_verified
		)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, TRUE)
		RETURNING id::text, name, category, relationship, bank_code, bank_name,
		          account_number, account_name, is_verified, is_active, created_at`,
		requestUserID(r), input.Name, input.Category, input.Relationship, account.BankCode,
		bankName, account.AccountNumber, account.AccountName,
	).Scan(
		&beneficiary.ID, &beneficiary.Name, &beneficiary.Category, &beneficiary.Relationship,
		&beneficiary.BankCode, &beneficiary.BankName, &beneficiary.AccountNumber, &beneficiary.AccountName,
		&beneficiary.IsVerified, &beneficiary.IsActive, &beneficiary.CreatedAt,
	)
	if err != nil {
		var databaseError *pgconn.PgError
		if errors.As(err, &databaseError) && databaseError.Code == "23505" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "This beneficiary bank account already exists"})
			return
		}
		s.logger.Error("beneficiary_create_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to add beneficiary"})
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"beneficiary": beneficiary})
}

type updateBeneficiaryRequest struct {
	Name          *string `json:"name"`
	Category      *string `json:"category"`
	Relationship  *string `json:"relationship"`
	BankCode      *string `json:"bankCode"`
	BankName      *string `json:"bankName"`
	AccountNumber *string `json:"accountNumber"`
	AccountName   *string `json:"accountName"`
	IsActive      *bool   `json:"isActive"`
}

func (s *Server) updateBeneficiary(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid beneficiary ID"})
		return
	}
	var input updateBeneficiaryRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.Name == nil && input.Category == nil && input.Relationship == nil && input.BankCode == nil &&
		input.BankName == nil && input.AccountNumber == nil && input.AccountName == nil && input.IsActive == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "At least one beneficiary field is required"})
		return
	}
	if input.Name != nil {
		*input.Name = strings.TrimSpace(*input.Name)
		if len(*input.Name) < 2 || len(*input.Name) > 100 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid beneficiary name"})
			return
		}
	}
	if input.Category != nil {
		*input.Category = strings.TrimSpace(*input.Category)
		if !validBeneficiaryCategory(*input.Category) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid beneficiary category"})
			return
		}
	}
	if input.Relationship != nil {
		*input.Relationship = strings.TrimSpace(*input.Relationship)
		if len(*input.Relationship) > 60 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid beneficiary relationship"})
			return
		}
	}

	var currentAccountNumber, currentBankCode string
	var currentIsVerified bool
	err := s.database.QueryRow(r.Context(), `
		SELECT account_number, bank_code, is_verified
		FROM beneficiaries
		WHERE id = $1 AND user_id = $2`,
		id, requestUserID(r),
	).Scan(&currentAccountNumber, &currentBankCode, &currentIsVerified)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Beneficiary not found"})
		return
	}
	if err != nil {
		s.logger.Error("beneficiary_read_for_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update beneficiary"})
		return
	}
	accountNumber, bankCode := currentAccountNumber, currentBankCode
	input.BankName = nil
	if input.AccountNumber != nil {
		accountNumber = strings.TrimSpace(*input.AccountNumber)
	}
	if input.BankCode != nil {
		bankCode = strings.TrimSpace(*input.BankCode)
	}
	if !nubanPattern.MatchString(accountNumber) || len(bankCode) < 2 || len(bankCode) > 20 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid bank account details"})
		return
	}
	var accountName *string
	verified := currentIsVerified
	if accountNumber != currentAccountNumber || bankCode != currentBankCode {
		resolved, resolvedBankName, resolveErr := s.resolveBankAccount(r, accountNumber, bankCode)
		if resolveErr != nil {
			s.writeBankResolutionError(w, resolveErr)
			return
		}
		accountNumber, bankCode = resolved.AccountNumber, resolved.BankCode
		accountName = &resolved.AccountName
		input.BankName = &resolvedBankName
		verified = true
	}

	var beneficiary beneficiaryResponse
	err = s.database.QueryRow(r.Context(), `
		UPDATE beneficiaries
		SET name = COALESCE($1, name),
		    category = COALESCE($2, category),
		    relationship = COALESCE($3, relationship),
		    bank_code = $4,
		    bank_name = COALESCE($5, bank_name),
		    account_number = $6,
		    account_name = COALESCE($7, account_name),
		    is_verified = $8,
		    is_active = COALESCE($9, is_active),
		    updated_at = NOW()
		WHERE id = $10 AND user_id = $11
		  AND account_number = $12 AND bank_code = $13
		RETURNING id::text, name, category, relationship, bank_code, bank_name,
		          account_number, account_name, is_verified, is_active, created_at`,
		input.Name, input.Category, input.Relationship, bankCode, input.BankName, accountNumber, accountName,
		verified, input.IsActive, id, requestUserID(r), currentAccountNumber, currentBankCode,
	).Scan(
		&beneficiary.ID, &beneficiary.Name, &beneficiary.Category, &beneficiary.Relationship,
		&beneficiary.BankCode, &beneficiary.BankName, &beneficiary.AccountNumber, &beneficiary.AccountName,
		&beneficiary.IsVerified, &beneficiary.IsActive, &beneficiary.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Beneficiary changed; reload and try again"})
		return
	}
	if err != nil {
		var databaseError *pgconn.PgError
		if errors.As(err, &databaseError) && databaseError.Code == "23505" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "This beneficiary bank account already exists"})
			return
		}
		s.logger.Error("beneficiary_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update beneficiary"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"beneficiary": beneficiary})
}

func (s *Server) deleteBeneficiary(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid beneficiary ID"})
		return
	}
	userID := requestUserID(r)
	tx, err := s.database.Begin(r.Context())
	if err != nil {
		s.logger.Error("beneficiary_delete_begin_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete beneficiary"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var beneficiaryID string
	err = tx.QueryRow(r.Context(), `SELECT id::text FROM beneficiaries WHERE id = $1 AND user_id = $2 FOR UPDATE`, id, userID).
		Scan(&beneficiaryID)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Beneficiary not found"})
		return
	}
	if err != nil {
		s.logger.Error("beneficiary_delete_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete beneficiary"})
		return
	}
	var linkedRules int
	if err := tx.QueryRow(r.Context(), `SELECT COUNT(*) FROM allocation_rules WHERE beneficiary_id = $1 AND user_id = $2`, id, userID).
		Scan(&linkedRules); err != nil {
		s.logger.Error("beneficiary_delete_rule_count_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete beneficiary"})
		return
	}
	if linkedRules > 0 && r.URL.Query().Get("force") != "true" {
		writeJSON(w, http.StatusConflict, map[string]any{
			"error": "This beneficiary is linked to allocation rules. Confirm deletion to remove the destination and its rules.",
			"code":  "DESTINATION_IN_USE", "linkedRulesCount": linkedRules,
		})
		return
	}
	if _, err := tx.Exec(r.Context(), `DELETE FROM beneficiaries WHERE id = $1 AND user_id = $2`, id, userID); err != nil {
		s.logger.Error("beneficiary_delete_failed", "error", err)
		var databaseError *pgconn.PgError
		if errors.As(err, &databaseError) && databaseError.Code == "23503" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "Beneficiary is referenced by financial records and cannot be deleted"})
			return
		}
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete beneficiary"})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("beneficiary_delete_commit_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete beneficiary"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func (s *Server) resolveBankAccount(r *http.Request, accountNumber, bankCode string) (paystackprovider.ResolvedAccount, string, error) {
	if s.paystack == nil {
		return paystackprovider.ResolvedAccount{}, "", paystackprovider.ErrNotConfigured
	}
	account, err := s.paystack.ResolveBankAccount(r.Context(), accountNumber, bankCode)
	if err != nil {
		return paystackprovider.ResolvedAccount{}, "", err
	}
	banks, err := s.paystack.ListBanks(r.Context())
	if err != nil {
		return paystackprovider.ResolvedAccount{}, "", err
	}
	for _, bank := range banks {
		if bank.Code == bankCode {
			return account, bank.Name, nil
		}
	}
	return paystackprovider.ResolvedAccount{}, "", errors.New("bank code is not available in provider directory")
}

func (s *Server) writeBankResolutionError(w http.ResponseWriter, err error) {
	if errors.Is(err, paystackprovider.ErrNotConfigured) {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Bank account verification is not configured"})
		return
	}
	s.logger.Error("bank_account_resolution_failed", "error", err)
	writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to verify bank account details"})
}

func validBeneficiaryCategory(category string) bool {
	_, ok := beneficiaryCategories[category]
	return ok
}
