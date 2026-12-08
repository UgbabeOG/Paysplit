package paystack

import (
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

type Client struct {
	secretKey string
	baseURL   string
	client    *http.Client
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
	AccountNumber string
	SenderName    string
}

func (c *Client) VerifyWebhookSignature(raw []byte, signature string) bool {
	if signature == "" {
		return false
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
	mac := hmac.New(sha512.New, []byte(c.secretKey))
	_, _ = mac.Write(raw)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(cleaned))
}

func (c *Client) VerifyIncomingPayment(ctx context.Context, reference string) (VerifiedIncomingPayment, error) {
	var transaction struct {
		Status    string `json:"status"`
		Reference string `json:"reference"`
		Amount    int64  `json:"amount"`
		Customer  struct {
			CustomerCode string `json:"customer_code"`
		} `json:"customer"`
		Authorization struct {
			ReceiverBankAccountNumber string `json:"receiver_bank_account_number"`
		} `json:"authorization"`
		Metadata struct {
			CustomerName string `json:"customer_name"`
		} `json:"metadata"`
	}
	if err := c.get(ctx, "/transaction/"+url.PathEscape(reference), &transaction); err != nil {
		return VerifiedIncomingPayment{}, err
	}
	accountNumber := strings.TrimSpace(transaction.Authorization.ReceiverBankAccountNumber)
	if transaction.Status != "success" || transaction.Reference != reference || transaction.Amount <= 0 || accountNumber == "" {
		return VerifiedIncomingPayment{}, errors.New("Paystack transaction verification did not provide a successful incoming payment")
	}
	return VerifiedIncomingPayment{
		Reference:     transaction.Reference,
		Status:        transaction.Status,
		AmountKobo:    transaction.Amount,
		AccountNumber: accountNumber,
		SenderName:    strings.TrimSpace(transaction.Metadata.CustomerName),
	}, nil
}

func NewClient(secretKey string) (*Client, error) {
	secretKey = strings.TrimSpace(secretKey)
	if secretKey == "" {
		return nil, ErrNotConfigured
	}
	if !strings.HasPrefix(secretKey, "sk_test_") {
		return nil, errors.New("Paystack integration only permits test-mode credentials")
	}
	return &Client{
		secretKey: secretKey,
		baseURL:   "https://api.paystack.co",
		client:    &http.Client{Timeout: 15 * time.Second},
	}, nil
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

func (c *Client) get(ctx context.Context, path string, destination any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return fmt.Errorf("create Paystack request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+c.secretKey)
	request.Header.Set("Accept", "application/json")
	response, err := c.client.Do(request)
	if err != nil {
		return errors.New("Paystack request failed or timed out")
	}
	defer response.Body.Close()
	if response.StatusCode < http.StatusOK || response.StatusCode >= http.StatusMultipleChoices {
		return fmt.Errorf("Paystack request failed with status %d", response.StatusCode)
	}
	var envelope struct {
		Status  bool            `json:"status"`
		Message string          `json:"message"`
		Data    json.RawMessage `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 1<<20)).Decode(&envelope); err != nil {
		return fmt.Errorf("decode Paystack response: %w", err)
	}
	if !envelope.Status || len(envelope.Data) == 0 || string(envelope.Data) == "null" {
		return errors.New("Paystack did not return a successful response")
	}
	if err := json.Unmarshal(envelope.Data, destination); err != nil {
		return fmt.Errorf("decode Paystack data: %w", err)
	}
	return nil
}
