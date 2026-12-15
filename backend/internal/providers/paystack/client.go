package paystack

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha512"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

var ErrNotConfigured = errors.New("Paystack test credentials are not configured")

type APIError struct {
	Message    string
	StatusCode int
	Code       string
	Uncertain  bool
}

func (e *APIError) Error() string {
	return e.Message
}

func IsUncertainError(err error) bool {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return apiErr.Uncertain
	}
	return false
}

type Client struct {
	secretKey     string
	webhookSecret string
	baseURL       string
	client        *http.Client
}

type Bank struct {
	Name string `json:"name"`
	Code string `json:"code"`
}

type ResolvedAccount struct {
	AccountNumber string `json:"accountNumber"`
	AccountName   string `json:"accountName"`
	BankCode      string `json:"bankCode"`
}

type VerifiedIncomingPayment struct {
	Reference     string
	Status        string
	AmountKobo    int64
	Currency      string
	Channel       string
	AccountNumber string
	SenderName    string
	SenderBank    string
	PaidAt        string
}

type DedicatedAccountInput struct {
	Email         string
	FirstName     string
	LastName      string
	Phone         string
	PreferredBank string
	// CustomerCode, when set, reuses an existing Paystack customer instead of
	// creating a new one. Callers persist the returned ProviderCustomerID so
	// retries never create duplicate Paystack customers.
	CustomerCode string
}

type CustomerInput struct {
	Email     string
	FirstName string
	LastName  string
	Phone     string
}

type DedicatedAccountResult struct {
	ProviderCustomerID string
	ProviderAccountID  string
	AccountNumber      string
	AccountName        string
	BankName           string
	BankCode           string
	AssignmentStatus   string
}

type TransferRecipientInput struct {
	Name          string
	AccountNumber string
	BankCode      string
}

type TransferRecipientResult struct {
	RecipientCode string
	AccountName   string
	BankName      string
}

type InitiateTransferInput struct {
	AmountKobo    int64
	RecipientCode string
	Reference     string
	Reason        string
}

type TransferResult struct {
	TransferCode  string
	Reference     string
	Status        string // "successful" | "failed" | "pending"
	FailureReason string
}

func NewClient(secretKey string) (*Client, error) {
	return NewClientWithBaseURL(secretKey, "https://api.paystack.co")
}

func NewClientWithBaseURL(secretKey, baseURL string) (*Client, error) {
	secretKey = strings.TrimSpace(secretKey)
	if secretKey == "" {
		return nil, ErrNotConfigured
	}
	if !strings.HasPrefix(secretKey, "sk_test_") {
		return nil, errors.New("Paystack integration only permits test-mode credentials (sk_test_) until live transfers are certified")
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = "https://api.paystack.co"
	}
	return &Client{
		secretKey:     secretKey,
		webhookSecret: secretKey,
		baseURL:       baseURL,
		client:        &http.Client{Timeout: 20 * time.Second},
	}, nil
}

func (c *Client) SetWebhookSecret(secret string) {
	if c == nil {
		return
	}
	if trimmed := strings.TrimSpace(secret); trimmed != "" {
		c.webhookSecret = trimmed
	}
}

func (c *Client) VerifyWebhookSignature(raw []byte, signature string) bool {
	if c == nil || signature == "" {
		return false
	}
	secret := c.webhookSecret
	if secret == "" {
		secret = c.secretKey
	}
	cleaned := signature
	if strings.Contains(signature, "v1=") {
		found := ""
		for _, part := range strings.Split(signature, ",") {
			part = strings.TrimSpace(part)
			if strings.HasPrefix(part, "v1=") {
				found = strings.TrimPrefix(part, "v1=")
				break
			}
		}
		cleaned = found
	}
	mac := hmac.New(sha512.New, []byte(secret))
	_, _ = mac.Write(raw)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(cleaned))
}

func (c *Client) ListBanks(ctx context.Context) ([]Bank, error) {
	var banks []struct {
		Name   string `json:"name"`
		Code   string `json:"code"`
		Active *bool  `json:"active"`
	}
	if err := c.get(ctx, "/bank?country=nigeria&perPage=100", &banks); err != nil {
		return nil, err
	}
	result := make([]Bank, 0, len(banks))
	for _, bank := range banks {
		if bank.Active != nil && !*bank.Active {
			continue
		}
		if strings.TrimSpace(bank.Name) == "" || strings.TrimSpace(bank.Code) == "" {
			continue
		}
		result = append(result, Bank{Name: bank.Name, Code: bank.Code})
	}
	if result == nil {
		result = []Bank{}
	}
	return result, nil
}

func (c *Client) ResolveBankAccount(ctx context.Context, accountNumber, bankCode string) (ResolvedAccount, error) {
	query := url.Values{}
	query.Set("account_number", accountNumber)
	query.Set("bank_code", bankCode)
	var account struct {
		AccountNumber string `json:"account_number"`
		AccountName   string `json:"account_name"`
	}
	if err := c.get(ctx, "/bank/resolve?"+query.Encode(), &account); err != nil {
		return ResolvedAccount{}, err
	}
	account.AccountNumber = strings.TrimSpace(account.AccountNumber)
	account.AccountName = strings.TrimSpace(account.AccountName)
	if account.AccountNumber != accountNumber || account.AccountName == "" {
		return ResolvedAccount{}, errors.New("Paystack returned an incomplete bank account resolution")
	}
	return ResolvedAccount{AccountNumber: account.AccountNumber, AccountName: account.AccountName, BankCode: bankCode}, nil
}

func (c *Client) CreateCustomer(ctx context.Context, input CustomerInput) (string, error) {
	phone := strings.TrimSpace(input.Phone)
	if phone == "" {
		phone = "+2348000000000"
	}
	var customer struct {
		CustomerCode string `json:"customer_code"`
	}
	if err := c.post(ctx, "/customer", map[string]any{
		"email":      input.Email,
		"first_name": fallbackStr(input.FirstName, "PaySplit"),
		"last_name":  fallbackStr(input.LastName, "User"),
		"phone":      phone,
	}, &customer); err != nil {
		return "", err
	}
	code := strings.TrimSpace(customer.CustomerCode)
	if code == "" {
		return "", &APIError{Message: "Paystack did not return a customer code", StatusCode: http.StatusBadGateway, Code: "CUSTOMER_CODE_MISSING"}
	}
	return code, nil
}

func (c *Client) CreateDedicatedAccount(ctx context.Context, input DedicatedAccountInput) (DedicatedAccountResult, error) {
	preferred := strings.TrimSpace(input.PreferredBank)
	if preferred == "" {
		preferred = "test-bank"
	}
	phone := strings.TrimSpace(input.Phone)
	if phone == "" {
		phone = "+2348000000000"
	}

	// Fast path: the caller already has a persisted Paystack customer code for
	// this user (e.g. from an earlier partial attempt). Reuse it so retries
	// never create duplicate Paystack customers, and create the DVA directly.
	if existing := strings.TrimSpace(input.CustomerCode); existing != "" {
		return c.createDVAForCustomer(ctx, existing, preferred, input)
	}

	var assignData struct {
		Customer struct {
			CustomerCode string `json:"customer_code"`
		} `json:"customer"`
		DedicatedAccount struct {
			ID            any    `json:"id"`
			AccountNumber string `json:"account_number"`
			AccountName   string `json:"account_name"`
			Assigned      *bool  `json:"assigned"`
			Bank          struct {
				Name string `json:"name"`
				Slug string `json:"slug"`
			} `json:"bank"`
		} `json:"dedicated_account"`
	}

	assignErr := c.post(ctx, "/dedicated_account/assign", map[string]any{
		"email":          input.Email,
		"first_name":     fallbackStr(input.FirstName, "PaySplit"),
		"last_name":      fallbackStr(input.LastName, "User"),
		"phone":          phone,
		"preferred_bank": preferred,
		"country":        "NG",
	}, &assignData)

	if assignErr == nil && strings.TrimSpace(assignData.DedicatedAccount.AccountNumber) != "" {
		return DedicatedAccountResult{
			ProviderCustomerID: assignData.Customer.CustomerCode,
			ProviderAccountID:  stringifyID(assignData.DedicatedAccount.ID),
			AccountNumber:      strings.TrimSpace(assignData.DedicatedAccount.AccountNumber),
			AccountName:        fallbackStr(assignData.DedicatedAccount.AccountName, strings.TrimSpace(input.FirstName+" "+input.LastName)),
			BankName:           fallbackStr(assignData.DedicatedAccount.Bank.Name, "Test Bank"),
			BankCode:           fallbackStr(assignData.DedicatedAccount.Bank.Slug, preferred),
			AssignmentStatus:   "active",
		}, nil
	}

	// The /assign endpoint is asynchronous per Paystack docs ("Assign dedicated
	// account in progress"); account details arrive via the
	// dedicatedaccount.assign.success webhook. When no synchronous account was
	// returned, reuse any customer code the assign call created, or create the
	// customer explicitly, then provision the DVA synchronously.
	customerCode := strings.TrimSpace(assignData.Customer.CustomerCode)
	if customerCode == "" {
		code, err := c.CreateCustomer(ctx, CustomerInput{
			Email:     input.Email,
			FirstName: input.FirstName,
			LastName:  input.LastName,
			Phone:     phone,
		})
		if err != nil {
			if assignErr != nil {
				return DedicatedAccountResult{}, assignErr
			}
			return DedicatedAccountResult{}, err
		}
		customerCode = code
	}

	return c.createDVAForCustomer(ctx, customerCode, preferred, input)
}

func (c *Client) createDVAForCustomer(ctx context.Context, customerCode, preferredBank string, input DedicatedAccountInput) (DedicatedAccountResult, error) {
	var dva struct {
		ID            any    `json:"id"`
		AccountNumber string `json:"account_number"`
		AccountName   string `json:"account_name"`
		Bank          struct {
			Name string `json:"name"`
			Slug string `json:"slug"`
		} `json:"bank"`
	}
	if err := c.post(ctx, "/dedicated_account", map[string]any{
		"customer":       customerCode,
		"preferred_bank": preferredBank,
	}, &dva); err != nil {
		return DedicatedAccountResult{}, err
	}
	if strings.TrimSpace(dva.AccountNumber) == "" {
		return DedicatedAccountResult{}, &APIError{Message: "Paystack dedicated virtual account assignment is pending", StatusCode: http.StatusBadGateway, Code: "DVA_PENDING"}
	}
	return DedicatedAccountResult{
		ProviderCustomerID: customerCode,
		ProviderAccountID:  stringifyID(dva.ID),
		AccountNumber:      strings.TrimSpace(dva.AccountNumber),
		AccountName:        fallbackStr(dva.AccountName, strings.TrimSpace(input.FirstName+" "+input.LastName)),
		BankName:           fallbackStr(dva.Bank.Name, "Test Bank"),
		BankCode:           fallbackStr(dva.Bank.Slug, preferredBank),
		AssignmentStatus:   "active",
	}, nil
}

func (c *Client) RequeryDedicatedAccount(ctx context.Context, accountNumber, providerSlug, date string) error {
	query := url.Values{}
	query.Set("account_number", accountNumber)
	if strings.TrimSpace(providerSlug) != "" {
		query.Set("provider_slug", providerSlug)
	} else {
		query.Set("provider_slug", "test-bank")
	}
	if strings.TrimSpace(date) != "" {
		query.Set("date", date)
	}
	var res any
	return c.get(ctx, "/dedicated_account/requery?"+query.Encode(), &res)
}

func (c *Client) VerifyIncomingPayment(ctx context.Context, reference string) (VerifiedIncomingPayment, error) {
	var tx struct {
		Status        string `json:"status"`
		Reference     string `json:"reference"`
		Amount        int64  `json:"amount"`
		Currency      string `json:"currency"`
		Channel       string `json:"channel"`
		PaidAt        string `json:"paid_at"`
		Authorization struct {
			ReceiverBankAccountNumber string `json:"receiver_bank_account_number"`
			AccountNumber             string `json:"account_number"`
			SenderName                string `json:"sender_name"`
			SenderBank                string `json:"sender_bank"`
			Bank                      string `json:"bank"`
		} `json:"authorization"`
		Metadata struct {
			CustomerName          string `json:"customer_name"`
			ReceiverAccountNumber string `json:"receiver_account_number"`
		} `json:"metadata"`
	}
	if err := c.get(ctx, "/transaction/verify/"+url.PathEscape(reference), &tx); err != nil {
		return VerifiedIncomingPayment{}, err
	}
	accountNumber := fallbackStr(
		tx.Authorization.ReceiverBankAccountNumber,
		fallbackStr(tx.Metadata.ReceiverAccountNumber, tx.Authorization.AccountNumber),
	)
	if tx.Status != "success" || tx.Reference != reference || tx.Amount <= 0 ||
		!strings.EqualFold(strings.TrimSpace(tx.Currency), "NGN") || accountNumber == "" {
		return VerifiedIncomingPayment{}, errors.New("Paystack transaction verification did not provide a successful incoming payment")
	}
	senderName := fallbackStr(tx.Authorization.SenderName, fallbackStr(tx.Metadata.CustomerName, "Employer / Payer"))
	senderBank := fallbackStr(tx.Authorization.SenderBank, fallbackStr(tx.Authorization.Bank, "Bank Transfer"))
	return VerifiedIncomingPayment{
		Reference:     tx.Reference,
		Status:        tx.Status,
		AmountKobo:    tx.Amount,
		Currency:      "NGN",
		Channel:       strings.TrimSpace(tx.Channel),
		AccountNumber: strings.TrimSpace(accountNumber),
		SenderName:    senderName,
		SenderBank:    senderBank,
		PaidAt:        fallbackStr(tx.PaidAt, time.Now().UTC().Format(time.RFC3339)),
	}, nil
}

func (c *Client) CreateTransferRecipient(ctx context.Context, input TransferRecipientInput) (TransferRecipientResult, error) {
	var data struct {
		RecipientCode string `json:"recipient_code"`
		Details       struct {
			AccountName string `json:"account_name"`
			BankName    string `json:"bank_name"`
		} `json:"details"`
	}
	err := c.post(ctx, "/transferrecipient", map[string]any{
		"type":           "nuban",
		"name":           input.Name,
		"account_number": input.AccountNumber,
		"bank_code":      input.BankCode,
		"currency":       "NGN",
	}, &data)
	if err != nil {
		return TransferRecipientResult{}, err
	}
	if strings.TrimSpace(data.RecipientCode) == "" {
		return TransferRecipientResult{}, &APIError{Message: "Paystack did not return a recipient code", StatusCode: http.StatusBadGateway, Code: "RECIPIENT_MISSING"}
	}
	return TransferRecipientResult{
		RecipientCode: strings.TrimSpace(data.RecipientCode),
		AccountName:   fallbackStr(data.Details.AccountName, input.Name),
		BankName:      strings.TrimSpace(data.Details.BankName),
	}, nil
}

func (c *Client) InitiateTransfer(ctx context.Context, input InitiateTransferInput) (TransferResult, error) {
	var data struct {
		TransferCode string `json:"transfer_code"`
		Reference    string `json:"reference"`
		Status       string `json:"status"`
		Reason       string `json:"reason"`
	}
	err := c.postWithRetrySafety(ctx, "/transfer", map[string]any{
		"source":    "balance",
		"amount":    input.AmountKobo,
		"recipient": input.RecipientCode,
		"reference": input.Reference,
		"reason":    input.Reason,
	}, &data)
	if err != nil {
		return TransferResult{}, err
	}
	return mapTransferResult(data.Status, fallbackStr(data.Reference, input.Reference), data.TransferCode, data.Reason), nil
}

func (c *Client) VerifyTransfer(ctx context.Context, reference string) (TransferResult, error) {
	var data struct {
		TransferCode string `json:"transfer_code"`
		Reference    string `json:"reference"`
		Status       string `json:"status"`
		Reason       string `json:"reason"`
	}
	if err := c.get(ctx, "/transfer/verify/"+url.PathEscape(reference), &data); err != nil {
		return TransferResult{}, err
	}
	return mapTransferResult(data.Status, fallbackStr(data.Reference, reference), data.TransferCode, data.Reason), nil
}

func mapTransferResult(rawStatus, ref, transferCode, reason string) TransferResult {
	status := "pending"
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "success", "successful":
		status = "successful"
	case "failed", "reversed":
		status = "failed"
	}
	failureReason := ""
	if status == "failed" {
		failureReason = fallbackStr(reason, "Transfer declined by Paystack")
	}
	return TransferResult{
		TransferCode:  strings.TrimSpace(transferCode),
		Reference:     ref,
		Status:        status,
		FailureReason: failureReason,
	}
}

func (c *Client) get(ctx context.Context, path string, destination any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return fmt.Errorf("create Paystack request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+c.secretKey)
	request.Header.Set("Accept", "application/json")
	return c.do(request, destination, false)
}

func (c *Client) post(ctx context.Context, path string, payload any, destination any) error {
	return c.postInternal(ctx, path, payload, destination, false)
}

func (c *Client) postWithRetrySafety(ctx context.Context, path string, payload any, destination any) error {
	return c.postInternal(ctx, path, payload, destination, true)
}

func (c *Client) postInternal(ctx context.Context, path string, payload any, destination any, markUncertain bool) error {
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("create Paystack request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+c.secretKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	return c.do(request, destination, markUncertain)
}

func (c *Client) do(request *http.Request, destination any, markUncertain bool) error {
	response, err := c.client.Do(request)
	if err != nil {
		return &APIError{
			Message:    "Paystack request failed or timed out",
			StatusCode: http.StatusGatewayTimeout,
			Code:       "PAYSTACK_NETWORK_TIMEOUT",
			Uncertain:  markUncertain,
		}
	}
	defer response.Body.Close()

	bodyBytes, readErr := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if readErr != nil {
		return &APIError{
			Message:    "Failed to read Paystack response",
			StatusCode: http.StatusBadGateway,
			Uncertain:  markUncertain,
		}
	}

	var envelope struct {
		Status  bool            `json:"status"`
		Message string          `json:"message"`
		Code    string          `json:"code"`
		Data    json.RawMessage `json:"data"`
	}
	_ = json.Unmarshal(bodyBytes, &envelope)

	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		msg := fallbackStr(envelope.Message, fmt.Sprintf("Paystack request failed with status %d", response.StatusCode))
		return &APIError{
			Message:    msg,
			StatusCode: response.StatusCode,
			Code:       envelope.Code,
			Uncertain:  markUncertain && response.StatusCode >= 500,
		}
	}
	if !envelope.Status {
		return &APIError{
			Message:    fallbackStr(envelope.Message, "Paystack did not return a successful response"),
			StatusCode: response.StatusCode,
			Code:       envelope.Code,
		}
	}
	if destination != nil && len(envelope.Data) > 0 && string(envelope.Data) != "null" {
		if err := json.Unmarshal(envelope.Data, destination); err != nil {
			return fmt.Errorf("decode Paystack data: %w", err)
		}
	} else if destination != nil && (len(envelope.Data) == 0 || string(envelope.Data) == "null") {
		if _, isAny := destination.(*any); !isAny {
			return errors.New("Paystack did not return a successful response")
		}
	}
	return nil
}

func stringifyID(val any) string {
	if val == nil {
		return ""
	}
	raw, _ := json.Marshal(val)
	return strings.Trim(string(raw), `"`)
}

func fallbackStr(val, fb string) string {
	trimmed := strings.TrimSpace(val)
	if trimmed != "" {
		return trimmed
	}
	return fb
}
