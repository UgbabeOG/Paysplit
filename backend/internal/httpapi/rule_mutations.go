package httpapi

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgtype"
)

const maxRuleAmountKobo int64 = 1_000_000_000_000

var uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

type ruleMutationRequest struct {
	Name            *string `json:"name"`
	DestinationType *string `json:"destinationType"`
	BeneficiaryID   *string `json:"beneficiaryId"`
	SavingsWalletID *string `json:"savingsWalletId"`
	RuleType        *string `json:"ruleType"`
	FixedAmountKobo *int64  `json:"fixedAmountKobo"`
	PercentageBPS   *int64  `json:"percentageBps"`
	Priority        *int    `json:"priority"`
	IsActive        *bool   `json:"isActive"`
	Status          *string `json:"status"`
}

type persistedRule struct {
	Name            string
	DestinationType string
	BeneficiaryID   string
	SavingsWalletID string
	RuleType        string
	FixedAmountKobo *int64
	PercentageBPS   *int64
	Priority        int
	IsActive        bool
	Status          string
}

func (s *Server) createRule(w http.ResponseWriter, r *http.Request) {
	var input ruleMutationRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	rule, err := newRule(input)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	userID := requestUserID(r)
	tx, err := s.database.Begin(r.Context())
	if err != nil {
		s.logger.Error("allocation_rule_create_begin_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to create allocation rule"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	if err := lockRuleOwner(r, tx, userID); err != nil {
		s.writeRuleMutationError(w, "allocation_rule_create_owner_lock_failed", "Unable to create allocation rule", err)
		return
	}
	if err := resolveRuleDestination(r, tx, userID, &rule, true); err != nil {
		s.writeRuleValidationError(w, err)
		return
	}
	if err := checkRuleDestinationAvailable(r, tx, userID, rule, ""); err != nil {
		s.writeRuleValidationError(w, err)
		return
	}
	if err := checkPercentageLimit(r, tx, userID, "", rule); err != nil {
		s.writeRuleValidationError(w, err)
		return
	}
	var ruleID string
	err = tx.QueryRow(r.Context(), `
		INSERT INTO allocation_rules (
			user_id, name, destination_type, beneficiary_id, savings_wallet_id,
			rule_type, fixed_amount_kobo, percentage_bps, priority, is_active, status
		)
		VALUES ($1, $2, $3, NULLIF($4, '')::uuid, NULLIF($5, '')::uuid, $6, $7, $8, $9, $10, $11)
		RETURNING id::text`,
		userID, rule.Name, rule.DestinationType, rule.BeneficiaryID, rule.SavingsWalletID,
		rule.RuleType, rule.FixedAmountKobo, rule.PercentageBPS, rule.Priority, rule.IsActive, rule.Status,
	).Scan(&ruleID)
	if err != nil {
		s.writeRuleDatabaseError(w, "allocation_rule_create_failed", "Unable to create allocation rule", err)
		return
	}
	rules, err := loadRulesFrom(r.Context(), tx, userID)
	if err != nil {
		s.writeRuleMutationError(w, "allocation_rule_create_readback_failed", "Unable to create allocation rule", err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.writeRuleMutationError(w, "allocation_rule_create_commit_failed", "Unable to create allocation rule", err)
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{"rule": findRule(rules, ruleID), "rules": rules})
}

func (s *Server) updateRule(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid rule ID"})
		return
	}
	var input ruleMutationRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	userID := requestUserID(r)
	tx, err := s.database.Begin(r.Context())
	if err != nil {
		s.logger.Error("allocation_rule_update_begin_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update allocation rule"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()
	if err := lockRuleOwner(r, tx, userID); err != nil {
		s.writeRuleMutationError(w, "allocation_rule_update_owner_lock_failed", "Unable to update allocation rule", err)
		return
	}

	var current persistedRule
	var currentBeneficiaryID, currentSavingsWalletID pgtype.Text
	var currentFixed, currentBPS pgtype.Int8
	err = tx.QueryRow(r.Context(), `
		SELECT name, destination_type, beneficiary_id::text, savings_wallet_id::text,
		       rule_type, fixed_amount_kobo, percentage_bps, priority, is_active,
		       COALESCE(status, CASE WHEN is_active THEN 'active' ELSE 'paused' END)
		FROM allocation_rules
		WHERE id = $1 AND user_id = $2
		FOR UPDATE`,
		id, userID,
	).Scan(
		&current.Name, &current.DestinationType, &currentBeneficiaryID, &currentSavingsWalletID,
		&current.RuleType, &currentFixed, &currentBPS, &current.Priority, &current.IsActive, &current.Status,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Rule not found"})
		return
	}
	if err != nil {
		s.writeRuleMutationError(w, "allocation_rule_update_read_failed", "Unable to update allocation rule", err)
		return
	}
	if currentBeneficiaryID.Valid {
		current.BeneficiaryID = currentBeneficiaryID.String
	}
	if currentSavingsWalletID.Valid {
		current.SavingsWalletID = currentSavingsWalletID.String
	}
	if currentFixed.Valid {
		current.FixedAmountKobo = &currentFixed.Int64
	}
	if currentBPS.Valid {
		current.PercentageBPS = &currentBPS.Int64
	}
	next, err := mergeRule(input, current)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	destinationChanged := input.DestinationType != nil && *input.DestinationType != current.DestinationType
	if err := resolveRuleDestination(r, tx, userID, &next, destinationChanged); err != nil {
		s.writeRuleValidationError(w, err)
		return
	}
	if err := checkRuleDestinationAvailable(r, tx, userID, next, id); err != nil {
		s.writeRuleValidationError(w, err)
		return
	}
	if err := checkPercentageLimit(r, tx, userID, id, next); err != nil {
		s.writeRuleValidationError(w, err)
		return
	}
	_, err = tx.Exec(r.Context(), `
		UPDATE allocation_rules
		SET name = $1, destination_type = $2,
		    beneficiary_id = NULLIF($3, '')::uuid, savings_wallet_id = NULLIF($4, '')::uuid,
		    rule_type = $5, fixed_amount_kobo = $6, percentage_bps = $7,
		    priority = $8, is_active = $9, status = $10, updated_at = NOW()
		WHERE id = $11 AND user_id = $12`,
		next.Name, next.DestinationType, next.BeneficiaryID, next.SavingsWalletID,
		next.RuleType, next.FixedAmountKobo, next.PercentageBPS, next.Priority, next.IsActive, next.Status, id, userID,
	)
	if err != nil {
		s.writeRuleDatabaseError(w, "allocation_rule_update_failed", "Unable to update allocation rule", err)
		return
	}
	rules, err := loadRulesFrom(r.Context(), tx, userID)
	if err != nil {
		s.writeRuleMutationError(w, "allocation_rule_update_readback_failed", "Unable to update allocation rule", err)
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.writeRuleMutationError(w, "allocation_rule_update_commit_failed", "Unable to update allocation rule", err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rule": findRule(rules, id), "rules": rules})
}

func (s *Server) deleteRule(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid rule ID"})
		return
	}
	tag, err := s.database.Exec(r.Context(), `DELETE FROM allocation_rules WHERE id = $1 AND user_id = $2`, id, requestUserID(r))
	if err != nil {
		s.logger.Error("allocation_rule_delete_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to delete allocation rule"})
		return
	}
	if tag.RowsAffected() == 0 {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Rule not found"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"deleted": true})
}

func newRule(input ruleMutationRequest) (persistedRule, error) {
	rule := persistedRule{Priority: 1, IsActive: true, Status: "active"}
	if input.Name == nil || input.DestinationType == nil || input.RuleType == nil {
		return rule, errors.New("Name, destination type, and rule type are required")
	}
	rule.Name = strings.TrimSpace(*input.Name)
	rule.DestinationType = *input.DestinationType
	rule.RuleType = *input.RuleType
	if input.Priority != nil {
		rule.Priority = *input.Priority
	}
	if input.Status != nil {
		rule.Status = strings.ToLower(strings.TrimSpace(*input.Status))
		rule.IsActive = rule.Status == "active"
	} else if input.IsActive != nil {
		rule.IsActive = *input.IsActive
		if rule.IsActive {
			rule.Status = "active"
		} else {
			rule.Status = "paused"
		}
	}
	if input.BeneficiaryID != nil {
		rule.BeneficiaryID = strings.TrimSpace(*input.BeneficiaryID)
	}
	if input.SavingsWalletID != nil {
		rule.SavingsWalletID = strings.TrimSpace(*input.SavingsWalletID)
	}
	rule.FixedAmountKobo = input.FixedAmountKobo
	rule.PercentageBPS = input.PercentageBPS
	if err := validatePersistedRule(rule); err != nil {
		return persistedRule{}, err
	}
	return rule, nil
}

func mergeRule(input ruleMutationRequest, current persistedRule) (persistedRule, error) {
	next := current
	if input.Name != nil {
		next.Name = strings.TrimSpace(*input.Name)
	}
	if input.DestinationType != nil {
		next.DestinationType = *input.DestinationType
	}
	if input.RuleType != nil {
		next.RuleType = *input.RuleType
	}
	if input.Priority != nil {
		next.Priority = *input.Priority
	}
	if input.Status != nil {
		next.Status = strings.ToLower(strings.TrimSpace(*input.Status))
		next.IsActive = next.Status == "active"
	} else if input.IsActive != nil {
		next.IsActive = *input.IsActive
		if next.IsActive {
			next.Status = "active"
		} else {
			next.Status = "paused"
		}
	}

	if next.DestinationType != current.DestinationType {
		next.BeneficiaryID = ""
		next.SavingsWalletID = ""
		if next.DestinationType == "beneficiary" && input.BeneficiaryID != nil {
			next.BeneficiaryID = strings.TrimSpace(*input.BeneficiaryID)
		}
		if next.DestinationType == "savings" && input.SavingsWalletID != nil {
			next.SavingsWalletID = strings.TrimSpace(*input.SavingsWalletID)
		}
	} else if next.DestinationType == "beneficiary" && input.BeneficiaryID != nil {
		next.BeneficiaryID = strings.TrimSpace(*input.BeneficiaryID)
	} else if next.DestinationType == "savings" && input.SavingsWalletID != nil {
		next.SavingsWalletID = strings.TrimSpace(*input.SavingsWalletID)
	}
	if next.RuleType != current.RuleType {
		next.FixedAmountKobo = nil
		next.PercentageBPS = nil
	}
	if input.FixedAmountKobo != nil {
		next.FixedAmountKobo = input.FixedAmountKobo
	}
	if input.PercentageBPS != nil {
		next.PercentageBPS = input.PercentageBPS
	}
	if err := validatePersistedRule(next); err != nil {
		return persistedRule{}, err
	}
	return next, nil
}

func validatePersistedRule(rule persistedRule) error {
	if len(rule.Name) < 2 || len(rule.Name) > 100 {
		return errors.New("Rule name must contain 2 to 100 characters")
	}
	if rule.DestinationType != "beneficiary" && rule.DestinationType != "savings" {
		return errors.New("Destination type must be beneficiary or savings")
	}
	if rule.RuleType != "fixed" && rule.RuleType != "percentage" {
		return errors.New("Rule type must be fixed or percentage")
	}
	if rule.Priority < 1 || rule.Priority > 10 {
		return errors.New("Priority must be between 1 and 10")
	}
	if rule.Status != "active" && rule.Status != "paused" && rule.Status != "draft" {
		return errors.New("Rule status must be active, paused, or draft")
	}
	if rule.RuleType == "fixed" {
		if rule.FixedAmountKobo == nil || *rule.FixedAmountKobo < 1 || *rule.FixedAmountKobo > maxRuleAmountKobo || rule.PercentageBPS != nil {
			return errors.New("Fixed rule requires a positive amount in kobo")
		}
	} else if rule.PercentageBPS == nil || *rule.PercentageBPS < 1 || *rule.PercentageBPS > 10_000 || rule.FixedAmountKobo != nil {
		return errors.New("Percentage rule requires 1 to 10000 basis points")
	}
	return nil
}

func lockRuleOwner(r *http.Request, tx pgx.Tx, userID string) error {
	var lockedID string
	return tx.QueryRow(r.Context(), `SELECT id::text FROM users WHERE id = $1 FOR UPDATE`, userID).Scan(&lockedID)
}

func resolveRuleDestination(r *http.Request, tx pgx.Tx, userID string, rule *persistedRule, creating bool) error {
	switch rule.DestinationType {
	case "beneficiary":
		if rule.BeneficiaryID == "" {
			return ruleProblem{status: http.StatusBadRequest, message: "Beneficiary is required for beneficiary rules"}
		}
		if !validUUID(rule.BeneficiaryID) {
			return ruleProblem{status: http.StatusBadRequest, message: "Invalid beneficiary ID"}
		}
		var id string
		err := tx.QueryRow(r.Context(), `
			SELECT id::text FROM beneficiaries WHERE id = $1 AND user_id = $2 FOR UPDATE`,
			rule.BeneficiaryID, userID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return ruleProblem{status: http.StatusNotFound, message: "Selected beneficiary does not exist"}
		}
		if err != nil {
			return err
		}
		rule.BeneficiaryID = id
		rule.SavingsWalletID = ""
	case "savings":
		if rule.SavingsWalletID == "" && creating {
			if err := tx.QueryRow(r.Context(), `
				SELECT id::text FROM savings_wallets WHERE user_id = $1 ORDER BY created_at ASC LIMIT 1 FOR UPDATE`,
				userID,
			).Scan(&rule.SavingsWalletID); errors.Is(err, pgx.ErrNoRows) {
				return ruleProblem{status: http.StatusNotFound, message: "Savings wallet not found"}
			} else if err != nil {
				return err
			}
		}
		if rule.SavingsWalletID == "" {
			return ruleProblem{status: http.StatusBadRequest, message: "Savings wallet is required for savings rules"}
		}
		if !validUUID(rule.SavingsWalletID) {
			return ruleProblem{status: http.StatusBadRequest, message: "Invalid savings wallet ID"}
		}
		var id string
		err := tx.QueryRow(r.Context(), `
			SELECT id::text FROM savings_wallets WHERE id = $1 AND user_id = $2 FOR UPDATE`,
			rule.SavingsWalletID, userID,
		).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return ruleProblem{status: http.StatusNotFound, message: "Selected wallet does not exist"}
		}
		if err != nil {
			return err
		}
		rule.SavingsWalletID = id
		rule.BeneficiaryID = ""
	}
	return nil
}

func checkRuleDestinationAvailable(r *http.Request, tx pgx.Tx, userID string, rule persistedRule, excludingID string) error {
	query := `
		SELECT id::text FROM allocation_rules
		WHERE user_id = $1 AND destination_type = $2`
	args := []any{userID, rule.DestinationType}
	if rule.DestinationType == "beneficiary" {
		query += ` AND beneficiary_id = $3`
		args = append(args, rule.BeneficiaryID)
	} else {
		query += ` AND savings_wallet_id = $3`
		args = append(args, rule.SavingsWalletID)
	}
	if excludingID != "" {
		query += ` AND id <> $4`
		args = append(args, excludingID)
	}
	query += ` LIMIT 1`
	var existingID string
	err := tx.QueryRow(r.Context(), query, args...).Scan(&existingID)
	if err == nil {
		return ruleProblem{
			status: http.StatusConflict, message: "Only one allocation rule is allowed per destination",
			code: "RULE_EXISTS_FOR_DESTINATION", existingRuleID: existingID,
		}
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	return nil
}

func checkPercentageLimit(r *http.Request, tx pgx.Tx, userID, excludingID string, rule persistedRule) error {
	if !rule.IsActive || rule.Status != "active" || rule.RuleType != "percentage" {
		return nil
	}
	var current int64
	var err error
	if excludingID == "" {
		err = tx.QueryRow(r.Context(), `
			SELECT COALESCE(SUM(percentage_bps), 0)::bigint
			FROM allocation_rules
			WHERE user_id = $1 AND is_active AND COALESCE(status, 'active') = 'active' AND rule_type = 'percentage'`,
			userID,
		).Scan(&current)
	} else {
		err = tx.QueryRow(r.Context(), `
			SELECT COALESCE(SUM(percentage_bps), 0)::bigint
			FROM allocation_rules
			WHERE user_id = $1 AND is_active AND COALESCE(status, 'active') = 'active' AND rule_type = 'percentage' AND id <> $2`,
			userID, excludingID,
		).Scan(&current)
	}
	if err != nil {
		return err
	}
	if current > 10_000-*rule.PercentageBPS {
		return ruleProblem{status: http.StatusBadRequest, message: "Active percentage rules cannot exceed 100% combined"}
	}
	return nil
}

func findRule(rules []allocationRuleResponse, id string) *allocationRuleResponse {
	for i := range rules {
		if rules[i].ID == id {
			return &rules[i]
		}
	}
	return nil
}

func validUUID(id string) bool {
	return uuidPattern.MatchString(id)
}

func (s *Server) writeRuleValidationError(w http.ResponseWriter, err error) {
	var problem ruleProblem
	if errors.As(err, &problem) {
		response := map[string]any{"error": problem.message}
		if problem.code != "" {
			response["code"] = problem.code
		}
		if problem.existingRuleID != "" {
			response["existingRuleId"] = problem.existingRuleID
		}
		writeJSON(w, problem.status, response)
		return
	}
	s.writeRuleMutationError(w, "allocation_rule_validation_failed", "Unable to update allocation rule", err)
}

func (s *Server) writeRuleMutationError(w http.ResponseWriter, event, message string, err error) {
	s.logger.Error(event, "error", err)
	writeJSON(w, http.StatusInternalServerError, map[string]string{"error": message})
}

func (s *Server) writeRuleDatabaseError(w http.ResponseWriter, event, message string, err error) {
	var databaseError *pgconn.PgError
	if errors.As(err, &databaseError) {
		if databaseError.Code == "23505" {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "Only one allocation rule is allowed per destination", "code": "RULE_EXISTS_FOR_DESTINATION"})
			return
		}
		if databaseError.Code == "23503" || databaseError.Code == "23514" {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid allocation rule details"})
			return
		}
	}
	s.writeRuleMutationError(w, event, message, err)
}

type ruleProblem struct {
	status         int
	message        string
	code           string
	existingRuleID string
}

func (problem ruleProblem) Error() string {
	return problem.message
}
