package httpapi

import (
	"context"
	"net/http"

	"github.com/UgbabeOG/Paysplit/backend/internal/allocations"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type allocationRuleResponse struct {
	ID                string  `json:"id"`
	Name              string  `json:"name"`
	DestinationType   string  `json:"destinationType"`
	BeneficiaryID     *string `json:"beneficiaryId"`
	SavingsWalletID   *string `json:"savingsWalletId"`
	DestinationLabel  string  `json:"destinationLabel"`
	RuleType          string  `json:"ruleType"`
	FixedAmountKobo   *int64  `json:"fixedAmountKobo"`
	PercentageBPS     *int64  `json:"percentageBps"`
	Priority          int     `json:"priority"`
	IsActive          bool    `json:"isActive"`
	DestinationActive bool    `json:"destinationActive"`
	CreatedAt         string  `json:"createdAt"`
}

func (s *Server) listRules(w http.ResponseWriter, r *http.Request) {
	result, err := s.loadRules(r.Context(), requestUserID(r))
	if err != nil {
		s.logger.Error("allocation_rules_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load allocation rules"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rules": result})
}

func (s *Server) loadRules(ctx context.Context, userID string) ([]allocationRuleResponse, error) {
	return loadRulesFrom(ctx, s.database, userID)
}

type allocationRuleQueryer interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}

func loadRulesFrom(ctx context.Context, queryer allocationRuleQueryer, userID string) ([]allocationRuleResponse, error) {
	rows, err := queryer.Query(ctx, `
		SELECT ar.id::text, ar.name, ar.destination_type,
		       ar.beneficiary_id::text, ar.savings_wallet_id::text,
		       COALESCE(b.name, sw.name, 'Inactive destination'),
		       ar.rule_type, ar.fixed_amount_kobo, ar.percentage_bps,
		       ar.priority, ar.is_active, ar.created_at::text,
		       COALESCE(b.is_active, sw.status = 'active', FALSE)
		FROM allocation_rules ar
		JOIN users u ON u.id = ar.user_id AND u.auth_provider = 'clerk'
		LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id AND b.user_id = ar.user_id
		LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id AND sw.user_id = ar.user_id
		WHERE u.id = $1
		ORDER BY ar.priority ASC, ar.created_at ASC, ar.id ASC`,
		userID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]allocationRuleResponse, 0)
	for rows.Next() {
		var rule allocationRuleResponse
		var beneficiaryID, savingsWalletID pgtype.Text
		var fixedAmount pgtype.Int8
		var percentage pgtype.Int4
		if err := rows.Scan(
			&rule.ID, &rule.Name, &rule.DestinationType, &beneficiaryID, &savingsWalletID,
			&rule.DestinationLabel, &rule.RuleType, &fixedAmount, &percentage,
			&rule.Priority, &rule.IsActive, &rule.CreatedAt, &rule.DestinationActive,
		); err != nil {
			return nil, err
		}
		if beneficiaryID.Valid {
			value := beneficiaryID.String
			rule.BeneficiaryID = &value
		}
		if savingsWalletID.Valid {
			value := savingsWalletID.String
			rule.SavingsWalletID = &value
		}
		if fixedAmount.Valid {
			value := fixedAmount.Int64
			rule.FixedAmountKobo = &value
		}
		if percentage.Valid {
			value := int64(percentage.Int32)
			rule.PercentageBPS = &value
		}
		result = append(result, rule)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return result, nil
}

type allocationPreviewRequest struct {
	GrossSalaryKobo int64 `json:"grossSalaryKobo"`
}

func (s *Server) previewAllocations(w http.ResponseWriter, r *http.Request) {
	var input allocationPreviewRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	rows, err := s.database.Query(r.Context(), `
		SELECT ar.id::text, ar.name, ar.destination_type,
		       COALESCE(ar.beneficiary_id::text, ''), COALESCE(ar.savings_wallet_id::text, ''),
		       COALESCE(b.name, sw.name, 'Inactive destination'),
		       ar.rule_type, COALESCE(ar.fixed_amount_kobo, 0), COALESCE(ar.percentage_bps, 0),
		       ar.priority, ar.created_at::text, ar.is_active,
		       COALESCE(b.is_active, sw.status = 'active', FALSE)
		FROM allocation_rules ar
		JOIN users u ON u.id = ar.user_id AND u.auth_provider = 'clerk'
		LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id AND b.user_id = ar.user_id
		LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id AND sw.user_id = ar.user_id
		WHERE u.id = $1
		ORDER BY ar.priority ASC, ar.created_at ASC, ar.id ASC`,
		requestUserID(r),
	)
	if err != nil {
		s.logger.Error("allocation_preview_rules_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to preview allocations"})
		return
	}
	defer rows.Close()
	rules := make([]allocations.Rule, 0)
	for rows.Next() {
		var rule allocations.Rule
		if err := rows.Scan(
			&rule.ID, &rule.Name, &rule.DestinationType, &rule.BeneficiaryID, &rule.SavingsWalletID,
			&rule.DestinationLabel, &rule.RuleType, &rule.FixedAmountKobo, &rule.PercentageBPS,
			&rule.Priority, &rule.CreatedAt, &rule.Active, &rule.DestinationActive,
		); err != nil {
			s.logger.Error("allocation_preview_rule_decode_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to preview allocations"})
			return
		}
		rules = append(rules, rule)
	}
	if err := rows.Err(); err != nil {
		s.logger.Error("allocation_preview_rules_iterate_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to preview allocations"})
		return
	}
	writeJSON(w, http.StatusOK, allocations.Calculate(input.GrossSalaryKobo, rules))
}
