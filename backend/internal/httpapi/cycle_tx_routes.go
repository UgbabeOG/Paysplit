package httpapi

import (
	"bytes"
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/UgbabeOG/Paysplit/backend/internal/ledger"
	"github.com/UgbabeOG/Paysplit/backend/internal/pdf"
	"github.com/UgbabeOG/Paysplit/backend/internal/security"
)

type salaryCycleItem struct {
	ID                  string     `json:"id"`
	ProviderReference   string     `json:"providerReference"`
	SenderName          string     `json:"senderName"`
	SenderBank          string     `json:"senderBank"`
	GrossAmountKobo     int64      `json:"grossAmountKobo"`
	AllocatedAmountKobo int64      `json:"allocatedAmountKobo"`
	RemainingAmountKobo int64      `json:"remainingAmountKobo"`
	Status              string     `json:"status"`
	FailureReason       string     `json:"failureReason"`
	ReceivedAt          time.Time  `json:"receivedAt"`
	ProcessedAt         *time.Time `json:"processedAt"`
}

type txItem struct {
	ID                string    `json:"id"`
	SalaryCycleID     *string   `json:"salaryCycleId"`
	TxType            string    `json:"txType"`
	DestinationLabel  string    `json:"destinationLabel"`
	AmountKobo        int64     `json:"amountKobo"`
	Currency          string    `json:"currency"`
	Status            string    `json:"status"`
	Provider          string    `json:"provider"`
	ProviderReference string    `json:"providerReference"`
	FailureReason     string    `json:"failureReason"`
	RetryCount        int       `json:"retryCount"`
	CreatedAt         time.Time `json:"createdAt"`
	UpdatedAt         time.Time `json:"updatedAt"`
}

type txFilter struct {
	TxType        string
	Status        string
	Search        string
	Scope         string
	BeneficiaryID string
	WalletID      string
	From          string
	To            string
	Limit         int
	Offset        int
}

func (s *Server) querySalaryCycles(ctx context.Context, userID string, limit int) ([]salaryCycleItem, error) {
	if limit <= 0 {
		limit = 50
	}
	rows, err := s.database.Query(ctx, `
		SELECT id::text, provider_reference, sender_name, sender_bank,
		       gross_amount_kobo, allocated_amount_kobo, remaining_amount_kobo,
		       status, failure_reason, received_at, processed_at
		FROM salary_cycles
		WHERE user_id = $1
		ORDER BY received_at DESC LIMIT $2`,
		userID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	res := make([]salaryCycleItem, 0)
	for rows.Next() {
		var it salaryCycleItem
		if err := rows.Scan(
			&it.ID, &it.ProviderReference, &it.SenderName, &it.SenderBank,
			&it.GrossAmountKobo, &it.AllocatedAmountKobo, &it.RemainingAmountKobo,
			&it.Status, &it.FailureReason, &it.ReceivedAt, &it.ProcessedAt,
		); err != nil {
			return nil, err
		}
		res = append(res, it)
	}
	return res, rows.Err()
}

func (s *Server) listSalaryCycles(w http.ResponseWriter, r *http.Request) {
	cycles, err := s.querySalaryCycles(r.Context(), requestUserID(r), 100)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load salary cycles"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cycles": cycles})
}

func (s *Server) getSalaryCycle(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid salary cycle ID"})
		return
	}
	uid := requestUserID(r)
	var it salaryCycleItem
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, provider_reference, sender_name, sender_bank,
		       gross_amount_kobo, allocated_amount_kobo, remaining_amount_kobo,
		       status, failure_reason, received_at, processed_at
		FROM salary_cycles WHERE id = $1 AND user_id = $2`,
		id, uid,
	).Scan(
		&it.ID, &it.ProviderReference, &it.SenderName, &it.SenderBank,
		&it.GrossAmountKobo, &it.AllocatedAmountKobo, &it.RemainingAmountKobo,
		&it.Status, &it.FailureReason, &it.ReceivedAt, &it.ProcessedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Salary cycle not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load salary cycle"})
		return
	}

	allocRows, _ := s.database.Query(r.Context(), `
		SELECT a.id::text, a.rule_name, a.destination_type, a.rule_type, a.percentage_bps, a.amount_kobo, a.priority, a.status, COALESCE(a.skip_reason, ''),
		       pt.id::text, pt.status, pt.provider_reference, COALESCE(pt.failure_reason, ''), COALESCE(pt.retry_count, 0)
		FROM allocations a
		LEFT JOIN payment_transactions pt ON pt.allocation_id = a.id
		WHERE a.salary_cycle_id = $1 AND a.user_id = $2
		ORDER BY a.priority ASC, a.created_at ASC`, id, uid)
	allocationsList := make([]map[string]any, 0)
	if allocRows != nil {
		defer allocRows.Close()
		for allocRows.Next() {
			var aid, rname, dtype, rtype, astat, sreason, failReason string
			var pct pgtype.Int4
			var ptID, ptStatus, ptRef pgtype.Text
			var amt int64
			var prio, retryCnt int
			if allocRows.Scan(&aid, &rname, &dtype, &rtype, &pct, &amt, &prio, &astat, &sreason, &ptID, &ptStatus, &ptRef, &failReason, &retryCnt) == nil {
				var pctVal *int32
				if pct.Valid {
					v := pct.Int32
					pctVal = &v
				}
				var ptIDPtr, ptStatPtr, ptRefPtr, failPtr *string
				if ptID.Valid {
					v := ptID.String
					ptIDPtr = &v
				}
				if ptStatus.Valid {
					v := ptStatus.String
					ptStatPtr = &v
				}
				if ptRef.Valid && ptRef.String != "" {
					v := ptRef.String
					ptRefPtr = &v
				}
				if failReason != "" {
					v := failReason
					failPtr = &v
				}
				allocationsList = append(allocationsList, map[string]any{
					"id": aid, "ruleName": rname, "destinationType": dtype,
					"ruleType": rtype, "percentageBps": pctVal, "amountKobo": amt,
					"priority": prio, "status": astat, "skipReason": sreason,
					"paymentTransactionId": ptIDPtr, "transferStatus": ptStatPtr,
					"providerReference": ptRefPtr, "failureReason": failPtr, "retryCount": retryCnt,
				})
			}
		}
	}

	txRows, _ := s.database.Query(r.Context(), `
		SELECT id::text, salary_cycle_id::text, tx_type, destination_label, amount_kobo, currency,
		       status, provider, COALESCE(provider_reference, ''), failure_reason, retry_count, created_at, updated_at
		FROM payment_transactions WHERE salary_cycle_id = $1 AND user_id = $2 ORDER BY created_at ASC`, id, uid)
	txs := scanTxRows(txRows)

	writeJSON(w, http.StatusOK, map[string]any{
		"cycle":        it,
		"allocations":  allocationsList,
		"transactions": txs,
	})
}

func (s *Server) processSalaryCycle(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid salary cycle ID"})
		return
	}
	if s.splits == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
		return
	}
	res, err := s.splits.ProcessSalaryCycle(r.Context(), id, requestUserID(r), "manual")
	if err != nil {
		s.writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) queryTransactions(ctx context.Context, userID string, f txFilter) ([]txItem, int, error) {
	if f.Limit <= 0 || f.Limit > 200 {
		f.Limit = 50
	}
	if f.Offset < 0 {
		f.Offset = 0
	}

	clauses := []string{"user_id = $1"}
	args := []any{userID}
	argIdx := 2

	add := func(sqlExpr string, val any) {
		clauses = append(clauses, fmt.Sprintf(sqlExpr, argIdx))
		args = append(args, val)
		argIdx++
	}

	if f.TxType != "" {
		add("tx_type = $%d", f.TxType)
	}
	if f.Status != "" {
		add("status = $%d", f.Status)
	}
	if f.BeneficiaryID != "" {
		add("beneficiary_id = $%d::uuid", f.BeneficiaryID)
	}
	if f.WalletID != "" {
		add("savings_wallet_id = $%d::uuid", f.WalletID)
	}
	if f.Search != "" {
		add("(destination_label ILIKE $%d OR COALESCE(provider_reference, '') ILIKE $%d)", "%"+f.Search+"%")
	}
	if f.From != "" {
		add("created_at >= $%d::timestamptz", f.From)
	}
	if f.To != "" {
		add("created_at <= $%d::timestamptz", f.To)
	}
	switch f.Scope {
	case "salary":
		clauses = append(clauses, "tx_type = 'salary_credit'")
	case "allocations":
		clauses = append(clauses, "tx_type IN ('savings_transfer', 'beneficiary_transfer')")
	case "wallets", "wallet":
		clauses = append(clauses, "tx_type IN ('savings_transfer', 'wallet_withdrawal')")
	case "transfers", "beneficiary":
		clauses = append(clauses, "tx_type IN ('beneficiary_transfer', 'reversal')")
	case "movements":
		clauses = append(clauses, "tx_type IN ('wallet_withdrawal', 'reversal', 'fee', 'refund')")
	}

	whereSQL := strings.Join(clauses, " AND ")
	var total int
	if err := s.database.QueryRow(ctx, "SELECT COUNT(*)::int FROM payment_transactions WHERE "+whereSQL, args...).Scan(&total); err != nil {
		return nil, 0, err
	}

	args = append(args, f.Limit, f.Offset)
	querySQL := fmt.Sprintf(`
		SELECT id::text, salary_cycle_id::text, tx_type, destination_label, amount_kobo, currency,
		       status, provider, COALESCE(provider_reference, ''), failure_reason, retry_count, created_at, updated_at
		FROM payment_transactions
		WHERE %s
		ORDER BY created_at DESC
		LIMIT $%d OFFSET $%d`, whereSQL, argIdx, argIdx+1)

	rows, err := s.database.Query(ctx, querySQL, args...)
	if err != nil {
		return nil, 0, err
	}
	return scanTxRows(rows), total, nil
}

func scanTxRows(rows pgx.Rows) []txItem {
	res := make([]txItem, 0)
	if rows == nil {
		return res
	}
	defer rows.Close()
	for rows.Next() {
		var t txItem
		var cycleID pgtype.Text
		if rows.Scan(
			&t.ID, &cycleID, &t.TxType, &t.DestinationLabel, &t.AmountKobo, &t.Currency,
			&t.Status, &t.Provider, &t.ProviderReference, &t.FailureReason, &t.RetryCount, &t.CreatedAt, &t.UpdatedAt,
		) == nil {
			if cycleID.Valid {
				v := cycleID.String
				t.SalaryCycleID = &v
			}
			res = append(res, t)
		}
	}
	return res
}

func (s *Server) listTransactions(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	txType := strings.TrimSpace(q.Get("txType"))
	if txType == "" {
		txType = strings.TrimSpace(q.Get("type"))
	}
	search := strings.TrimSpace(q.Get("q"))
	if search == "" {
		search = strings.TrimSpace(q.Get("search"))
	}
	txs, total, err := s.queryTransactions(r.Context(), requestUserID(r), txFilter{
		TxType: txType,
		Status: strings.TrimSpace(q.Get("status")),
		Search: search,
		Scope:  strings.TrimSpace(q.Get("scope")),
		From:   strings.TrimSpace(q.Get("from")),
		To:     strings.TrimSpace(q.Get("to")),
		Limit:  limit,
		Offset: offset,
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load transactions"})
		return
	}
	if limit <= 0 || limit > 200 {
		limit = 50
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"transactions": txs,
		"total":        total,
		"limit":        limit,
		"offset":       offset,
	})
}

func (s *Server) getTransaction(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid transaction ID"})
		return
	}
	uid := requestUserID(r)
	var t txItem
	var cycleID, ledgerTxID, ledgerRef pgtype.Text
	var idempotencyKey string
	err := s.database.QueryRow(r.Context(), `
		SELECT pt.id::text, pt.salary_cycle_id::text, pt.tx_type, pt.destination_label, pt.amount_kobo, pt.currency,
		       pt.status, pt.provider, COALESCE(pt.provider_reference, ''), pt.failure_reason, pt.retry_count,
		       pt.idempotency_key, pt.ledger_transaction_id::text, lt.reference,
		       pt.created_at, pt.updated_at
		FROM payment_transactions pt
		LEFT JOIN ledger_transactions lt ON lt.id = pt.ledger_transaction_id
		WHERE pt.id = $1 AND pt.user_id = $2`,
		id, uid,
	).Scan(
		&t.ID, &cycleID, &t.TxType, &t.DestinationLabel, &t.AmountKobo, &t.Currency,
		&t.Status, &t.Provider, &t.ProviderReference, &t.FailureReason, &t.RetryCount,
		&idempotencyKey, &ledgerTxID, &ledgerRef,
		&t.CreatedAt, &t.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Transaction not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load transaction"})
		return
	}
	if cycleID.Valid {
		v := cycleID.String
		t.SalaryCycleID = &v
	}
	var ledgerRefPtr *string
	if ledgerRef.Valid {
		v := ledgerRef.String
		ledgerRefPtr = &v
	}

	entries := make([]map[string]any, 0)
	if ledgerTxID.Valid {
		if lRows, lErr := s.database.Query(r.Context(), `
			SELECT fa.account_type, le.direction, le.amount_kobo
			FROM ledger_entries le
			JOIN financial_accounts fa ON fa.id = le.financial_account_id
			WHERE le.ledger_transaction_id = $1
			ORDER BY le.created_at ASC`, ledgerTxID.String); lErr == nil {
			defer lRows.Close()
			for lRows.Next() {
				var acctType, dir string
				var amt int64
				if lRows.Scan(&acctType, &dir, &amt) == nil {
					entries = append(entries, map[string]any{
						"accountType": acctType,
						"direction":   dir,
						"amountKobo":  amt,
					})
				}
			}
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"transaction": map[string]any{
			"id":                t.ID,
			"salaryCycleId":     t.SalaryCycleID,
			"txType":            t.TxType,
			"destinationLabel":  t.DestinationLabel,
			"amountKobo":        t.AmountKobo,
			"currency":          t.Currency,
			"status":            t.Status,
			"provider":          t.Provider,
			"providerReference": t.ProviderReference,
			"failureReason":     t.FailureReason,
			"retryCount":        t.RetryCount,
			"createdAt":         t.CreatedAt,
			"updatedAt":         t.UpdatedAt,
			"idempotencyKey":    idempotencyKey,
			"ledgerReference":   ledgerRefPtr,
			"ledgerEntries":     entries,
		},
	})
}

func (s *Server) reverseTransaction(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid transaction ID"})
		return
	}
	if s.splits == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Split service is not configured"})
		return
	}
	if err := s.splits.ReverseFailedTransferToCollection(r.Context(), id, requestUserID(r)); err != nil {
		s.writeDomainError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"reversed": true})
}

func (s *Server) getTransactionReceipt(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid transaction ID"})
		return
	}
	uid := requestUserID(r)
	var firstName, lastName, email string
	_ = s.database.QueryRow(r.Context(), `SELECT first_name, last_name, email FROM users WHERE id = $1`, uid).
		Scan(&firstName, &lastName, &email)
	holder := strings.TrimSpace(firstName + " " + lastName)
	if holder == "" {
		holder = email
	}

	var t txItem
	var cycleID pgtype.Text
	err := s.database.QueryRow(r.Context(), `
		SELECT id::text, salary_cycle_id::text, tx_type, destination_label, amount_kobo, currency,
		       status, provider, COALESCE(provider_reference, ''), failure_reason, retry_count, created_at, updated_at
		FROM payment_transactions WHERE id = $1 AND user_id = $2`,
		id, uid,
	).Scan(
		&t.ID, &cycleID, &t.TxType, &t.DestinationLabel, &t.AmountKobo, &t.Currency,
		&t.Status, &t.Provider, &t.ProviderReference, &t.FailureReason, &t.RetryCount, &t.CreatedAt, &t.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "Transaction not found"})
		return
	}
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load receipt"})
		return
	}

	if r.URL.Query().Get("format") == "pdf" {
		rawPDF, pdfErr := pdf.GenerateTransactionReceipt(pdf.ReceiptData{
			ReceiptID:         t.ID,
			AccountHolder:     holder,
			AccountEmail:      email,
			TransactionType:   t.TxType,
			DestinationLabel:  t.DestinationLabel,
			AmountKobo:        t.AmountKobo,
			Status:            t.Status,
			Provider:          t.Provider,
			ProviderReference: t.ProviderReference,
			CreatedAt:         t.CreatedAt.UTC().Format(time.RFC3339),
			FailureReason:     t.FailureReason,
		})
		if pdfErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to generate PDF receipt"})
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="paysplit-receipt-%s.pdf"`, t.ID))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(rawPDF)
		return
	}

	receiptNum := "RCP-" + strings.ToUpper(strings.ReplaceAll(t.ID, "-", "")[:8])
	nowISO := time.Now().UTC().Format(time.RFC3339)
	writeJSON(w, http.StatusOK, map[string]any{
		"receipt": map[string]any{
			"receiptId":         t.ID,
			"receiptNumber":     receiptNum,
			"issuedAt":          nowISO,
			"transactionId":     t.ID,
			"accountHolder":     holder,
			"accountEmail":      email,
			"txType":            t.TxType,
			"destination":       t.DestinationLabel,
			"destinationLabel":  t.DestinationLabel,
			"amountKobo":        t.AmountKobo,
			"formattedAmount":   security.FormatNGNFromKobo(t.AmountKobo),
			"currency":          t.Currency,
			"status":            t.Status,
			"provider":          t.Provider,
			"providerReference": t.ProviderReference,
			"failureReason":     t.FailureReason,
			"timestamp":         t.CreatedAt,
			"createdAt":         t.CreatedAt,
		},
	})
}

func (s *Server) getStatements(w http.ResponseWriter, r *http.Request) {
	uid := requestUserID(r)
	q := r.URL.Query()
	format := strings.ToLower(strings.TrimSpace(q.Get("format")))
	if format == "" {
		format = "json"
	}

	var firstName, lastName, email string
	_ = s.database.QueryRow(r.Context(), `SELECT first_name, last_name, email FROM users WHERE id = $1`, uid).
		Scan(&firstName, &lastName, &email)
	holder := strings.TrimSpace(firstName + " " + lastName)
	if holder == "" {
		holder = email
	}

	recon, err := ledger.ReconcileUserBalances(r.Context(), s.database, uid)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to reconcile statement ledger"})
		return
	}

	txs, _, err := s.queryTransactions(r.Context(), uid, txFilter{
		From:  strings.TrimSpace(q.Get("from")),
		To:    strings.TrimSpace(q.Get("to")),
		Limit: 200,
	})
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to generate statement"})
		return
	}

	periodLabel := "All time"
	if q.Get("from") != "" || q.Get("to") != "" {
		periodLabel = fmt.Sprintf("%s to %s", fallbackStr(q.Get("from"), "start"), fallbackStr(q.Get("to"), "now"))
	}

	switch format {
	case "csv":
		var buf bytes.Buffer
		cw := csv.NewWriter(&buf)
		_ = cw.Write([]string{"Transaction ID", "Timestamp", "Type", "Destination", "Amount (Kobo)", "Amount (NGN)", "Status", "Provider", "Reference"})
		for _, t := range txs {
			_ = cw.Write([]string{
				t.ID,
				t.CreatedAt.UTC().Format(time.RFC3339),
				t.TxType,
				t.DestinationLabel,
				strconv.FormatInt(t.AmountKobo, 10),
				fmt.Sprintf("%.2f", float64(t.AmountKobo)/100.0),
				t.Status,
				t.Provider,
				t.ProviderReference,
			})
		}
		cw.Flush()
		w.Header().Set("Content-Type", "text/csv; charset=utf-8")
		w.Header().Set("Content-Disposition", `attachment; filename="paysplit-statement.csv"`)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(buf.Bytes())
		return

	case "pdf":
		entries := make([]pdf.StatementEntry, 0, len(txs))
		for _, t := range txs {
			entries = append(entries, pdf.StatementEntry{
				Date:        t.CreatedAt.UTC().Format("2006-01-02"),
				Type:        t.TxType,
				Reference:   t.ProviderReference,
				Description: t.DestinationLabel,
				Status:      t.Status,
				AmountKobo:  t.AmountKobo,
			})
		}
		rawPDF, pdfErr := pdf.GenerateAccountStatement(pdf.StatementData{
			AccountHolder: holder,
			Email:         email,
			GeneratedAt:   time.Now().UTC().Format(time.RFC3339),
			PeriodLabel:   periodLabel,
			Summary: pdf.StatementSummary{
				TotalInflowKobo:        recon.ExternalFundingKobo,
				TotalDisbursedKobo:     recon.ExternalDisbursementKobo,
				CollectionBalanceKobo:  recon.CollectionKobo,
				SavingsBalanceKobo:     recon.SavingsKobo,
				ReconciliationBalanced: recon.EquationBalanced && recon.EntriesBalanced && recon.ProjectionsMatchLedger,
			},
			Transactions: entries,
		})
		if pdfErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to generate PDF statement"})
			return
		}
		w.Header().Set("Content-Type", "application/pdf")
		w.Header().Set("Content-Disposition", `attachment; filename="paysplit-statement.pdf"`)
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(rawPDF)
		return

	default:
		generatedAt := time.Now().UTC().Format(time.RFC3339)
		stmt := map[string]any{
			"accountHolder":  holder,
			"email":          email,
			"generatedAt":    generatedAt,
			"periodLabel":    periodLabel,
			"reconciliation": recon,
			"transactions":   txs,
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"accountHolder":  holder,
			"email":          email,
			"generatedAt":    generatedAt,
			"periodLabel":    periodLabel,
			"reconciliation": recon,
			"transactions":   txs,
			"statement":      stmt,
		})
	}
}

func (s *Server) listNotifications(w http.ResponseWriter, r *http.Request) {
	rows, err := s.database.Query(r.Context(), `
		SELECT id::text, category, title, message, email_status, read_at, created_at
		FROM notifications WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
		requestUserID(r),
	)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load notifications"})
		return
	}
	defer rows.Close()

	list := make([]map[string]any, 0)
	unread := 0
	for rows.Next() {
		var id, cat, title, msg, eStat string
		var readAt *time.Time
		var createdAt time.Time
		if rows.Scan(&id, &cat, &title, &msg, &eStat, &readAt, &createdAt) == nil {
			isRead := readAt != nil
			if !isRead {
				unread++
			}
			list = append(list, map[string]any{
				"id":          id,
				"category":    cat,
				"title":       title,
				"message":     msg,
				"emailStatus": eStat,
				"readAt":      readAt,
				"isRead":      isRead,
				"createdAt":   createdAt,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"notifications": list, "unreadCount": unread})
}

func (s *Server) markNotificationRead(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if !validUUID(id) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid notification ID"})
		return
	}
	_, _ = s.database.Exec(r.Context(), `UPDATE notifications SET read_at = COALESCE(read_at, NOW()) WHERE id = $1 AND user_id = $2`, id, requestUserID(r))
	writeJSON(w, http.StatusOK, map[string]bool{"read": true})
}

func (s *Server) markAllNotificationsRead(w http.ResponseWriter, r *http.Request) {
	_, _ = s.database.Exec(r.Context(), `UPDATE notifications SET read_at = COALESCE(read_at, NOW()) WHERE user_id = $1`, requestUserID(r))
	writeJSON(w, http.StatusOK, map[string]bool{"allRead": true})
}

func (s *Server) listAuditLogs(w http.ResponseWriter, r *http.Request) {
	rows, err := s.database.Query(r.Context(), `
		SELECT id::text, actor_type, actor_email, action, resource_type, resource_id, metadata, created_at
		FROM audit_logs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
		requestUserID(r),
	)
	if err != nil {
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load audit logs"})
		return
	}
	defer rows.Close()
	list := make([]map[string]any, 0)
	for rows.Next() {
		var id, actorType, actorEmail, action, resType, resID string
		var meta []byte
		var createdAt time.Time
		if rows.Scan(&id, &actorType, &actorEmail, &action, &resType, &resID, &meta, &createdAt) == nil {
			list = append(list, map[string]any{
				"id":            id,
				"actorType":     actorType,
				"actorEmail":    actorEmail,
				"action":        action,
				"resourceType":  resType,
				"resource_type": resType,
				"resourceId":    resID,
				"metadata":      string(meta),
				"createdAt":     createdAt,
				"created_at":    createdAt,
			})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"logs":      list,
		"auditLogs": list,
	})
}

func fallbackStr(val, fb string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed != "" {
		return trimmed
	}
	return fb
}
