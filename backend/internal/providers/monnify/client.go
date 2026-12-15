// Package monnify implements the payment-provider gateway interfaces used by
// the httpapi and splits packages on top of Monnify's Reserved Accounts and
// Disbursements APIs. It replaces the Paystack integration: reserved account
// numbers (NUBANs) are created via POST /bank-transfer/reserved-accounts in
// the sandbox (https://sandbox.monnify.com) unless configured otherwise.
//
// Credentials come from MONNIFY_API_KEY, MONNIFY_SECRET_KEY and
// MONNIFY_CONTRACT_CODE and must never be exposed to the frontend.
package monnify

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"crypto/sha512"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	paystack "github.com/UgbabeOG/Paysplit/backend/internal/providers/paystack"
)

const defaultBaseURL = "https://sandbox.monnify.com"

var ErrNotConfigured = paystack.ErrNotConfigured

type Client struct {
	apiKey       string
	secretKey    string
	contractCode string
	baseURL      string
	http         *http.Client

	mu          sync.Mutex
	accessToken string
	tokenExpiry time.Time
}

func NewClient(apiKey, secretKey, contractCode, baseURL string) (*Client, error) {
	apiKey = strings.TrimSpace(apiKey)
	secretKey = strings.TrimSpace(secretKey)
	contractCode = strings.TrimSpace(contractCode)
	if apiKey == "" || secretKey == "" || contractCode == "" {
		return nil, ErrNotConfigured
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = defaultBaseURL
	}
	return &Client{
		apiKey:       apiKey,
		secretKey:    secretKey,
		contractCode: contractCode,
		baseURL:      baseURL,
		http:         &http.Client{Timeout: 20 * time.Second},
	}, nil
}

// IsConfigured reports whether the client holds usable credentials. A
// successfully constructed client is always configured.
func (c *Client) IsConfigured() bool { return c != nil }

// SignatureRequired reports whether webhook signatures must be present.
// Monnify only signs production notifications; sandbox notifications may omit
// the header, in which case callers must confirm the payment via API lookup.
func (c *Client) SignatureRequired() bool {
	lower := strings.ToLower(c.baseURL)
	return !strings.Contains(lower, "sandbox") &&
		!strings.Contains(lower, "localhost") &&
		!strings.Contains(lower, "127.0.0.1")
}

type envelope struct {
	RequestSuccessful bool            `json:"requestSuccessful"`
	ResponseMessage   string          `json:"responseMessage"`
	ResponseCode      string          `json:"responseCode"`
	ResponseBody      json.RawMessage `json:"responseBody"`
}

func (c *Client) token(ctx context.Context) (string, error) {
	c.mu.Lock()
	if c.accessToken != "" && time.Now().Before(c.tokenExpiry) {
		token := c.accessToken
		c.mu.Unlock()
		return token, nil
	}
	c.mu.Unlock()

	basic := base64.StdEncoding.EncodeToString([]byte(c.apiKey + ":" + c.secretKey))
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+"/api/v1/auth/login", nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Authorization", "Basic "+basic)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	if resp.StatusCode != http.StatusOK {
		return "", &paystack.APIError{Message: "Monnify authentication failed", StatusCode: resp.StatusCode, Code: "AUTH_FAILED"}
	}
	var env envelope
	if err := json.Unmarshal(body, &env); err != nil {
		return "", err
	}
	if !env.RequestSuccessful || env.ResponseCode != "0" {
		return "", &paystack.APIError{Message: fallbackStr(env.ResponseMessage, "Monnify authentication failed"), StatusCode: resp.StatusCode, Code: fallbackStr(env.ResponseCode, "AUTH_FAILED")}
	}
	var tok struct {
		AccessToken string `json:"accessToken"`
		ExpiresIn   int64  `json:"expiresIn"`
	}
	if err := json.Unmarshal(env.ResponseBody, &tok); err != nil {
		return "", err
	}
	if strings.TrimSpace(tok.AccessToken) == "" {
		return "", errors.New("Monnify login did not return an access token")
	}
	ttl := time.Duration(tok.ExpiresIn) * time.Second
	if ttl <= 0 {
		ttl = 300 * time.Second
	}
	c.mu.Lock()
	c.accessToken = tok.AccessToken
	// Refresh a minute early to absorb clock skew and in-flight requests.
	c.tokenExpiry = time.Now().Add(ttl - time.Minute)
	token := c.accessToken
	c.mu.Unlock()
	return token, nil
}

func (c *Client) invalidateToken() {
	c.mu.Lock()
	c.accessToken = ""
	c.tokenExpiry = time.Time{}
	c.mu.Unlock()
}

// do performs an authenticated Monnify API call and decodes responseBody.
func (c *Client) do(ctx context.Context, method, path string, payload any, out any) error {
	var bodyReader io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(encoded)
	}
	token, err := c.token(ctx)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, bodyReader)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if err != nil {
		return err
	}
	if resp.StatusCode == http.StatusUnauthorized {
		c.invalidateToken()
		return &paystack.APIError{Message: "Monnify access token expired or invalid", StatusCode: resp.StatusCode, Code: "TOKEN_EXPIRED"}
	}
	var env envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		return &paystack.APIError{Message: "Unexpected Monnify response", StatusCode: resp.StatusCode, Code: "BAD_RESPONSE"}
	}
	if !env.RequestSuccessful || env.ResponseCode != "0" {
		return &paystack.APIError{
			Message:    fallbackStr(env.ResponseMessage, "Monnify API request failed"),
			StatusCode: resp.StatusCode,
			Code:       fallbackStr(env.ResponseCode, "API_ERROR"),
		}
	}
	if out != nil && len(env.ResponseBody) > 0 {
		if err := json.Unmarshal(env.ResponseBody, out); err != nil {
			return err
		}
	}
	return nil
}

func (c *Client) VerifyWebhookSignature(raw []byte, signature string) bool {
	signature = strings.TrimSpace(signature)
	if signature == "" {
		return false
	}
	mac := hmac.New(sha512.New, []byte(c.secretKey))
	mac.Write(raw)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(strings.ToLower(signature)))
}

// ListBanks returns Monnify's supported bank list mapped to the gateway DTO.
func (c *Client) ListBanks(ctx context.Context) ([]paystack.Bank, error) {
	var banks []struct {
		Name string `json:"name"`
		Code string `json:"code"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/banks", nil, &banks); err != nil {
		return nil, err
	}
	result := make([]paystack.Bank, 0, len(banks))
	for _, bank := range banks {
		if strings.TrimSpace(bank.Name) == "" || strings.TrimSpace(bank.Code) == "" {
			continue
		}
		result = append(result, paystack.Bank{Name: bank.Name, Code: bank.Code})
	}
	return result, nil
}

// ResolveBankAccount performs a Monnify name enquiry for a bank account.
func (c *Client) ResolveBankAccount(ctx context.Context, accountNumber, bankCode string) (paystack.ResolvedAccount, error) {
	query := url.Values{}
	query.Set("accountNumber", strings.TrimSpace(accountNumber))
	query.Set("bankCode", strings.TrimSpace(bankCode))
	var data struct {
		AccountNumber string `json:"accountNumber"`
		AccountName   string `json:"accountName"`
		BankCode      string `json:"bankCode"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v2/disbursements/account/validate?"+query.Encode(), nil, &data); err != nil {
		return paystack.ResolvedAccount{}, err
	}
	if strings.TrimSpace(data.AccountName) == "" {
		return paystack.ResolvedAccount{}, errors.New("Monnify name enquiry did not return an account name")
	}
	return paystack.ResolvedAccount{
		AccountNumber: fallbackStr(data.AccountNumber, strings.TrimSpace(accountNumber)),
		AccountName:   strings.TrimSpace(data.AccountName),
		BankCode:      fallbackStr(data.BankCode, strings.TrimSpace(bankCode)),
	}, nil
}

// accountReferenceFor derives a stable, unique reserved-account reference per
// user email so retries reuse the same Monnify reservation instead of
// creating duplicates.
func accountReferenceFor(email string) string {
	sum := sha256.Sum256([]byte(strings.ToLower(strings.TrimSpace(email))))
	return "PS-" + strings.ToUpper(hex.EncodeToString(sum[:]))[:24]
}

type reservedAccountData struct {
	AccountNumber        string `json:"accountNumber"`
	AccountName          string `json:"accountName"`
	BankName             string `json:"bankName"`
	BankCode             string `json:"bankCode"`
	ReservationReference string `json:"reservationReference"`
	AccountReference     string `json:"accountReference"`
	Status               string `json:"status"`
}

func (d reservedAccountData) result(reference, fallbackName string) paystack.DedicatedAccountResult {
	status := strings.ToLower(strings.TrimSpace(d.Status))
	if status == "" {
		status = "active"
	}
	return paystack.DedicatedAccountResult{
		ProviderCustomerID: reference,
		ProviderAccountID:  d.ReservationReference,
		AccountNumber:      strings.TrimSpace(d.AccountNumber),
		AccountName:        fallbackStr(d.AccountName, fallbackName),
		BankName:           fallbackStr(d.BankName, "Partner Bank"),
		BankCode:           fallbackStr(d.BankCode, "reserved-account"),
		AssignmentStatus:   status,
	}
}

func (c *Client) getReservedAccount(ctx context.Context, reference string) (reservedAccountData, error) {
	var data reservedAccountData
	err := c.do(ctx, http.MethodGet, "/api/v1/bank-transfer/reserved-accounts/"+url.PathEscape(reference), nil, &data)
	return data, err
}

// CreateDedicatedAccount reserves a Monnify account number (NUBAN) for the
// user. When input.CustomerCode is a previously persisted account reference,
// it is reused so retries never create duplicate reservations.
func (c *Client) CreateDedicatedAccount(ctx context.Context, input paystack.DedicatedAccountInput) (paystack.DedicatedAccountResult, error) {
	name := strings.TrimSpace(strings.TrimSpace(input.FirstName) + " " + strings.TrimSpace(input.LastName))
	if name == "" {
		name = "PaySplit User"
	}
	reference := strings.TrimSpace(input.CustomerCode)
	if reference == "" {
		reference = accountReferenceFor(input.Email)
	}
	// Idempotent recovery: if a previous attempt already reserved this
	// account (e.g. the process died before persisting it), reuse it instead
	// of creating a duplicate reservation.
	if existing, err := c.getReservedAccount(ctx, reference); err == nil &&
		strings.TrimSpace(existing.AccountNumber) != "" &&
		strings.EqualFold(strings.TrimSpace(existing.Status), "ACTIVE") {
		return existing.result(reference, name), nil
	}

	var data reservedAccountData
	if err := c.do(ctx, http.MethodPost, "/api/v1/bank-transfer/reserved-accounts", map[string]any{
		"accountReference": reference,
		"accountName":      name,
		"currencyCode":     "NGN",
		"contractCode":     c.contractCode,
		"customerEmail":    input.Email,
		"customerName":     name,
	}, &data); err != nil {
		return paystack.DedicatedAccountResult{}, err
	}
	if strings.TrimSpace(data.AccountNumber) == "" {
		return paystack.DedicatedAccountResult{}, &paystack.APIError{Message: "Monnify reserved account assignment is pending", StatusCode: http.StatusBadGateway, Code: "DVA_PENDING"}
	}
	return data.result(reference, name), nil
}

// RequeryDedicatedAccount is a no-op for Monnify: there is no account-number
// requery endpoint, and incoming reserved-account credits are confirmed via
// webhook notifications (which the caller still verifies through the API).
func (c *Client) RequeryDedicatedAccount(_ context.Context, _, _, _ string) error {
	return nil
}

// VerifyIncomingPayment re-checks a Monnify transaction by reference and
// normalizes it into the gateway DTO. Amounts arrive in naira and are
// converted to exact kobo.
func (c *Client) VerifyIncomingPayment(ctx context.Context, reference string) (paystack.VerifiedIncomingPayment, error) {
	var tx struct {
		TransactionReference string          `json:"transactionReference"`
		PaymentReference     string          `json:"paymentReference"`
		PaymentStatus        string          `json:"paymentStatus"`
		TransactionStatus    string          `json:"transactionStatus"`
		AmountPaid           json.RawMessage `json:"amountPaid"`
		Currency             string          `json:"currency"`
		PaymentMethod        string          `json:"paymentMethod"`
		PaidOn               string          `json:"paidOn"`
		Product              struct {
			Type string `json:"type"`
		} `json:"product"`
		DestinationAccountInformation struct {
			AccountNumber string `json:"accountNumber"`
		} `json:"destinationAccountInformation"`
		PaymentSourceInformation []struct {
			AccountName string `json:"accountName"`
			BankName    string `json:"bankName"`
		} `json:"paymentSourceInformation"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v1/transactions/"+url.PathEscape(reference), nil, &tx); err != nil {
		return paystack.VerifiedIncomingPayment{}, err
	}
	statusRaw := fallbackStr(tx.PaymentStatus, tx.TransactionStatus)
	params := map[string]bool{"PAID": true, "SUCCESS": true, "SUCCESSFUL": true, "COMPLETED": true}
	paid := params[strings.ToUpper(strings.TrimSpace(statusRaw))]
	amountKobo, amountErr := nairaToKobo(tx.AmountPaid)
	accountNumber := strings.TrimSpace(tx.DestinationAccountInformation.AccountNumber)
	refMatches := strings.EqualFold(tx.TransactionReference, reference) || strings.EqualFold(tx.PaymentReference, reference)
	currencyOK := tx.Currency == "" || strings.EqualFold(strings.TrimSpace(tx.Currency), "NGN")
	if !paid || !refMatches || amountErr != nil || amountKobo <= 0 || !currencyOK || accountNumber == "" {
		return paystack.VerifiedIncomingPayment{}, errors.New("Monnify transaction verification did not provide a successful incoming payment")
	}
	channel := "reserved_account"
	if method := strings.ToLower(strings.TrimSpace(tx.PaymentMethod)); method != "" && !strings.EqualFold(tx.Product.Type, "RESERVED_ACCOUNT") {
		channel = method
	}
	senderName := "Employer / Payer"
	senderBank := "Bank Transfer"
	if len(tx.PaymentSourceInformation) > 0 {
		senderName = fallbackStr(tx.PaymentSourceInformation[0].AccountName, senderName)
		senderBank = fallbackStr(tx.PaymentSourceInformation[0].BankName, senderBank)
	}
	return paystack.VerifiedIncomingPayment{
		Reference:     reference,
		Status:        "success",
		AmountKobo:    amountKobo,
		Currency:      "NGN",
		Channel:       channel,
		AccountNumber: accountNumber,
		SenderName:    senderName,
		SenderBank:    senderBank,
		PaidAt:        normalizePaidAt(tx.PaidOn),
	}, nil
}

// CreateTransferRecipient resolves the beneficiary account name via Monnify
// name enquiry and encodes bank + account in the recipient code.
func (c *Client) CreateTransferRecipient(ctx context.Context, input paystack.TransferRecipientInput) (paystack.TransferRecipientResult, error) {
	resolved, err := c.ResolveBankAccount(ctx, input.AccountNumber, input.BankCode)
	if err != nil {
		return paystack.TransferRecipientResult{}, err
	}
	bankName := ""
	if banks, bankErr := c.ListBanks(ctx); bankErr == nil {
		for _, bank := range banks {
			if bank.Code == resolved.BankCode {
				bankName = bank.Name
				break
			}
		}
	}
	return paystack.TransferRecipientResult{
		RecipientCode: resolved.BankCode + ":" + resolved.AccountNumber,
		AccountName:   resolved.AccountName,
		BankName:      bankName,
	}, nil
}

// InitiateTransfer starts a Monnify single disbursement. The beneficiary name
// is re-resolved immediately before sending because Monnify rejects transfers
// whose destination name does not match the account.
func (c *Client) InitiateTransfer(ctx context.Context, input paystack.InitiateTransferInput) (paystack.TransferResult, error) {
	bankCode, accountNumber, err := decodeRecipientCode(input.RecipientCode)
	if err != nil {
		return paystack.TransferResult{}, err
	}
	resolved, err := c.ResolveBankAccount(ctx, accountNumber, bankCode)
	if err != nil {
		return paystack.TransferResult{}, err
	}
	var data struct {
		Reference string `json:"reference"`
		Status    string `json:"status"`
		SessionID string `json:"sessionId"`
	}
	if err := c.do(ctx, http.MethodPost, "/api/v2/disbursements/single", map[string]any{
		"amount":                   float64(input.AmountKobo) / 100,
		"reference":                input.Reference,
		"narration":                fallbackStr(input.Reason, "Salary allocation payout"),
		"destinationBankCode":      bankCode,
		"destinationAccountNumber": accountNumber,
		"destinationAccountName":   resolved.AccountName,
		"currency":                 "NGN",
	}, &data); err != nil {
		return paystack.TransferResult{}, err
	}
	status := mapDisbursementStatus(data.Status)
	failure := ""
	if status == "failed" {
		failure = "Monnify disbursement failed with status " + strings.TrimSpace(data.Status)
	}
	return paystack.TransferResult{
		TransferCode:  fallbackStr(data.SessionID, fallbackStr(data.Reference, input.Reference)),
		Reference:     fallbackStr(data.Reference, input.Reference),
		Status:        status,
		FailureReason: failure,
	}, nil
}

// VerifyTransfer fetches the current Monnify disbursement status. Pending
// results stay pending so the worker reconciles instead of assuming failure.
func (c *Client) VerifyTransfer(ctx context.Context, reference string) (paystack.TransferResult, error) {
	var data struct {
		Reference string `json:"reference"`
		Status    string `json:"status"`
		SessionID string `json:"sessionId"`
	}
	if err := c.do(ctx, http.MethodGet, "/api/v2/disbursements/single/"+url.PathEscape(reference), nil, &data); err != nil {
		return paystack.TransferResult{}, err
	}
	status := mapDisbursementStatus(data.Status)
	failure := ""
	if status == "failed" {
		failure = "Monnify disbursement failed with status " + strings.TrimSpace(data.Status)
	}
	return paystack.TransferResult{
		TransferCode:  fallbackStr(data.SessionID, fallbackStr(data.Reference, reference)),
		Reference:     fallbackStr(data.Reference, reference),
		Status:        status,
		FailureReason: failure,
	}, nil
}

func mapDisbursementStatus(status string) string {
	switch strings.ToUpper(strings.TrimSpace(status)) {
	case "SUCCESS", "COMPLETED", "SUCCESSFUL":
		return "successful"
	case "FAILED", "REVERSED", "EXPIRED", "OTP_EMAIL_DISPATCH_FAILED":
		return "failed"
	default:
		// PENDING, IN_PROGRESS, PENDING_AUTHORIZATION (MFA/OTP), unknown:
		// never treat as final — the worker keeps reconciling.
		return "pending"
	}
}

func decodeRecipientCode(code string) (bankCode, accountNumber string, err error) {
	bankCode, accountNumber, found := strings.Cut(strings.TrimSpace(code), ":")
	if !found || strings.TrimSpace(bankCode) == "" || strings.TrimSpace(accountNumber) == "" {
		return "", "", fmt.Errorf("invalid Monnify recipient code")
	}
	return strings.TrimSpace(bankCode), strings.TrimSpace(accountNumber), nil
}

// nairaToKobo converts a JSON naira amount (integer or decimal) into exact
// kobo without floating-point arithmetic.
func nairaToKobo(raw json.RawMessage) (int64, error) {
	text := strings.TrimSpace(string(raw))
	if text == "" || text == "null" {
		return 0, errors.New("missing amount")
	}
	rat, ok := new(big.Rat).SetString(text)
	if !ok {
		return 0, fmt.Errorf("invalid amount %q", text)
	}
	scaled := new(big.Rat).Mul(rat, big.NewRat(100, 1))
	num, den := scaled.Num(), scaled.Denom()
	quotient, remainder := new(big.Int).QuoRem(num, den, new(big.Int))
	// Round half away from zero for non-exact inputs.
	if new(big.Int).Mul(remainder, big.NewInt(2)).Cmp(den) >= 0 {
		if scaled.Sign() < 0 {
			quotient.Sub(quotient, big.NewInt(1))
		} else {
			quotient.Add(quotient, big.NewInt(1))
		}
	}
	return quotient.Int64(), nil
}

func normalizePaidAt(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return time.Now().UTC().Format(time.RFC3339)
	}
	layouts := []string{time.RFC3339Nano, time.RFC3339, "2006-01-02 15:04:05.999", "2006-01-02 15:04:05", "2006-01-02T15:04:05.999"}
	for _, layout := range layouts {
		if parsed, err := time.Parse(layout, value); err == nil {
			return parsed.UTC().Format(time.RFC3339)
		}
	}
	return time.Now().UTC().Format(time.RFC3339)
}

func fallbackStr(value, fallback string) string {
	if strings.TrimSpace(value) != "" {
		return value
	}
	return fallback
}
