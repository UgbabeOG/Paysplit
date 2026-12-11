package httpapi

import (
	"context"
	"errors"
	"net/http"

	"github.com/UgbabeOG/Paysplit/backend/internal/allocations"
	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

type allocationRuleResponse struct {
	ID                  string  `json:"id"`
	Name                string  `json:"name"`
	DestinationType     string  `json:"destinationType"`
	BeneficiaryID       *string `json:"beneficiaryId"`
	SavingsWalletID     *string `json:"savingsWalletId"`
	DestinationLabel    string  `json:"destinationLabel"`
	DestinationCategory string  `json:"destinationCategory"`
	RuleType            string  `json:"ruleType"`
	FixedAmountKobo     *int64  `json:"fixedAmountKobo"`
	PercentageBPS       *int64  `json:"percentageBps"`
	Priority            int     `json:"priority"`
	IsActive            bool    `json:"isActive"`
	Status              string  `json:"status"`
	DestinationActive   bool    `json:"destinationActive"`
	CreatedAt           string  `json:"createdAt"`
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

func (s *Server) getRule(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid rule ID"})
		return
	}
	uid := requestUserID(r)
	rules, err := s.loadRules(r.Context(), uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load allocation rule"})
		return
	}
	found := findRule(rules, id)
	if found == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Rule not found"})
		return
	}

	var totalAllocatedKobo int64
	executions := make([]map[string]any, 0)
	if rows, qErr := s.database.Query(r.Context(), `
		SELECT a.id::text, a.salary_cycle_id::text, sc.provider_reference, sc.gross_amount_kobo,
		       a.amount_kobo, a.status, COALESCE(a.skip_reason, ''),
		       pt.id::text, pt.status, a.created_at
		FROM allocations a
		JOIN salary_cycles sc ON sc.id = a.salary_cycle_id
		LEFT JOIN payment_transactions pt ON pt.allocation_id = a.id
		WHERE a.allocation_rule_id = $1 AND a.user_id = $2
		ORDER BY a.created_at DESC LIMIT 50`,
		id, uid,
	); qErr == nil {
		defer rows.Close()
		for rows.Next() {
			var aid, scID, cycleRef, astat, sreason string
			var ptID, ptStatus pgtype.Text
			var grossKobo, amtKobo int64
			var executedAt any
			if rows.Scan(&aid, &scID, &cycleRef, &grossKobo, &amtKobo, &astat, &sreason, &ptID, &ptStatus, &executedAt) == nil {
				if astat == "completed" {
					totalAllocatedKobo += amtKobo
				}
				var ptIDPtr, ptStatusPtr *string
				if ptID.Valid {
					v := ptID.String
					ptIDPtr = &v
				}
				if ptStatus.Valid {
					v := ptStatus.String
					ptStatusPtr = &v
				}
				executions = append(executions, map[string]any{
					"id":                   aid,
					"salaryCycleId":        scID,
					"cycleReference":       cycleRef,
					"cycleGrossAmountKobo": grossKobo,
					"amountKobo":           amtKobo,
					"status":               astat,
					"skipReason":           sreason,
					"paymentTransactionId": ptIDPtr,
					"transferStatus":       ptStatusPtr,
					"executedAt":           executedAt,
				})
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"rule":               found,
		"totalAllocatedKobo": totalAllocatedKobo,
		"executions":         executions,
	})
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
		       COALESCE(b.category, sw.category, 'Other'),
		       ar.rule_type, ar.fixed_amount_kobo, ar.percentage_bps,
		       ar.priority, ar.is_active,
		       COALESCE(ar.status, CASE WHEN ar.is_active THEN 'active' ELSE 'paused' END),
		       ar.created_at::text,
		       COALESCE(b.is_active, sw.status = 'active', FALSE)
		FROM allocation_rules ar
		LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id AND b.user_id = ar.user_id
		LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id AND sw.user_id = ar.user_id
		WHERE ar.user_id = $1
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
			&rule.DestinationLabel, &rule.DestinationCategory,
			&rule.RuleType, &fixedAmount, &percentage,
			&rule.Priority, &rule.IsActive, &rule.Status, &rule.CreatedAt, &rule.DestinationActive,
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
		rule.IsActive = rule.IsActive && rule.Status == "active"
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
		       ar.priority, ar.created_at::text,
		       (ar.is_active AND COALESCE(ar.status, CASE WHEN ar.is_active THEN 'active' ELSE 'paused' END) = 'active'),
		       COALESCE(b.is_active, sw.status = 'active', FALSE)
		FROM allocation_rules ar
		LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id AND b.user_id = ar.user_id
		LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id AND sw.user_id = ar.user_id
		WHERE ar.user_id = $1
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

func (s *Server) getAllocationsEligible(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	var kycStatus string
	_ = s.database.QueryRow(r.Context(), `SELECT COALESCE(status, 'unverified') FROM kyc_records WHERE user_id = $1`, uid).Scan(&kycStatus)
	if kycStatus == "" {
		kycStatus = "unverified"
	}

	recon, _ := ledger.ReconcileUserBalances(r.Context(), s.database, uid)

	rows, err := s.database.Query(r.Context(), `
		SELECT id::text, provider_reference, gross_amount_kobo, remaining_amount_kobo, status, received_at::text
		FROM salary_cycles
		WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed') AND remaining_amount_kobo > 0
		ORDER BY received_at ASC`,
		uid,
	)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to inspect eligible cycles"})
		return
	}
	defer rows.Close()

	eligibleCycles := make([]map[string]any, 0)
	var firstCycle map[string]any
	var firstGross, firstRemaining int64
	for rows.Next() {
		var cid, ref, status, receivedAt string
		var grossKobo, remainingKobo int64
		if rows.Scan(&cid, &ref, &grossKobo, &remainingKobo, &status, &receivedAt) == nil {
			item := map[string]any{
				"id":                  cid,
				"providerReference":   ref,
				"grossAmountKobo":     grossKobo,
				"remainingAmountKobo": remainingKobo,
				"status":              status,
				"receivedAt":          receivedAt,
			}
			eligibleCycles = append(eligibleCycles, item)
			if firstCycle == nil {
				firstCycle = item
				firstGross = grossKobo
				firstRemaining = remainingKobo
			}
		}
	}

	var nextPreview any
	if firstCycle != nil || recon.CollectionKobo > 0 {
		previewBase := firstRemaining
		if previewBase <= 0 {
			previewBase = firstGross
		}
		if previewBase <= 0 {
			previewBase = recon.CollectionKobo
		}
		if previewBase > 0 {
			if rRows, rErr := s.database.Query(r.Context(), `
				SELECT ar.id::text, ar.name, ar.destination_type,
				       COALESCE(ar.beneficiary_id::text, ''), COALESCE(ar.savings_wallet_id::text, ''),
				       COALESCE(b.name, sw.name, 'Inactive destination'),
				       ar.rule_type, COALESCE(ar.fixed_amount_kobo, 0), COALESCE(ar.percentage_bps, 0),
				       ar.priority, ar.created_at::text,
				       (ar.is_active AND COALESCE(ar.status, CASE WHEN ar.is_active THEN 'active' ELSE 'paused' END) = 'active'),
				       COALESCE(b.is_active, sw.status = 'active', FALSE)
				FROM allocation_rules ar
				LEFT JOIN beneficiaries b ON b.id = ar.beneficiary_id AND b.user_id = ar.user_id
				LEFT JOIN savings_wallets sw ON sw.id = ar.savings_wallet_id AND sw.user_id = ar.user_id
				WHERE ar.user_id = $1
				ORDER BY ar.priority ASC, ar.created_at ASC, ar.id ASC`, uid); rErr == nil {
				defer rRows.Close()
				calcRules := make([]allocations.Rule, 0)
				for rRows.Next() {
					var rule allocations.Rule
					if rRows.Scan(
						&rule.ID, &rule.Name, &rule.DestinationType, &rule.BeneficiaryID, &rule.SavingsWalletID,
						&rule.DestinationLabel, &rule.RuleType, &rule.FixedAmountKobo, &rule.PercentageBPS,
						&rule.Priority, &rule.CreatedAt, &rule.Active, &rule.DestinationActive,
					) == nil {
						calcRules = append(calcRules, rule)
					}
				}
				nextPreview = allocations.Calculate(previewBase, calcRules)
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"eligible":              kycStatus == "verified" && len(eligibleCycles) > 0,
		"kycStatus":             kycStatus,
		"cycle":                 firstCycle,
		"eligibleCycles":        eligibleCycles,
		"collectionBalanceKobo": recon.CollectionKobo,
		"nextCyclePreview":      nextPreview,
	})
}

type runNowRequest struct {
	SalaryCycleID string `json:"salaryCycleId"`
}

func (s *Server) runNowAllocations(w http.ResponseWriter, r *http.Request) {
	if s.splits == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
		return
	}
	var input runNowRequest
	if r.ContentLength > 0 {
		if !decodeRequest(w, r, &input) {
			return
		}
	}
	uid := requestUserID(r)
	cycleID := input.SalaryCycleID
	if cycleID != "" && !validUUID(cycleID) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid salary cycle ID"})
		return
	}
	if cycleID == "" {
		err := s.database.QueryRow(r.Context(), `
			SELECT id::text FROM salary_cycles
			WHERE user_id = $1 AND status IN ('received', 'partially_completed', 'failed')
			ORDER BY received_at DESC LIMIT 1`,
			uid,
		).Scan(&cycleID)
		if errors.Is(err, pgx.ErrNoRows) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "No eligible unsplit salary cycle found to run right now."})
			return
		}
		if err != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to locate salary cycle"})
			return
		}
	}

	res, err := s.splits.ProcessSalaryCycle(r.Context(), cycleID, uid, "manual")
	if err != nil {
		s.writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}
