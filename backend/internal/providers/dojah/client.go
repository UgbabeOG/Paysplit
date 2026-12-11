package dojah

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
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

var ErrNotConfigured = errors.New("Dojah KYC credentials are not configured")

type Client struct {
	appID     string
	secretKey string
	baseURL   string
	client    *http.Client
}

type NinSelfieResult struct {
	Matched      bool
	Confidence   float64
	ReferenceID  string
	ProviderCode string
}

type BvnResult struct {
	Matched      bool
	ReferenceID  string
	ProviderCode string
}

type BvnSelfieResult struct {
	Matched      bool
	Confidence   float64
	ReferenceID  string
	ProviderCode string
}

func (c *Client) VerifyBVNWithSelfie(ctx context.Context, bvn, selfieBase64 string, threshold float64) (BvnSelfieResult, error) {
	if threshold < 50 || threshold > 100 {
		return BvnSelfieResult{}, errors.New("Dojah selfie threshold must be between 50 and 100")
	}
	cleaned := strings.TrimPrefix(selfieBase64, "data:image/jpeg;base64,")
	cleaned = strings.TrimPrefix(cleaned, "data:image/png;base64,")
	payload := map[string]any{"bvn": bvn, "selfie_image": cleaned, "threshold": threshold}
	var response struct {
		Error  string `json:"error"`
		Entity struct {
			ReferenceID        string `json:"reference_id"`
			SelfieVerification struct {
				Match           *bool    `json:"match"`
				ConfidenceValue *float64 `json:"confidence_value"`
			} `json:"selfie_verification"`
		} `json:"entity"`
	}
	if err := c.post(ctx, "/api/v1/kyc/bvn/verify", payload, &response); err != nil {
		return BvnSelfieResult{}, err
	}
	match := response.Entity.SelfieVerification.Match
	confidence := response.Entity.SelfieVerification.ConfidenceValue
	if response.Error != "" || match == nil || confidence == nil || *confidence < 0 || *confidence > 100 ||
		strings.TrimSpace(response.Entity.ReferenceID) == "" {
		return BvnSelfieResult{}, errors.New("Dojah returned an incomplete BVN selfie result")
	}
	matched := *match && *confidence >= threshold
	code := "LIVENESS_FAILED"
	if matched {
		code = "VERIFIED"
	}
	return BvnSelfieResult{Matched: matched, Confidence: *confidence, ReferenceID: response.Entity.ReferenceID, ProviderCode: code}, nil
}

func NewClient(appID, secretKey, baseURL string) (*Client, error) {
	appID = strings.TrimSpace(appID)
	secretKey = strings.TrimSpace(secretKey)
	if appID == "" || secretKey == "" {
		return nil, ErrNotConfigured
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = "https://sandbox.dojah.io"
	}
	parsed, err := url.ParseRequestURI(baseURL)
	if err != nil || parsed.Host == "" ||
		(parsed.Scheme != "https" && !(parsed.Scheme == "http" && (parsed.Hostname() == "127.0.0.1" || parsed.Hostname() == "localhost"))) {
		return nil, errors.New("Dojah base URL must be HTTPS")
	}
	return &Client{
		appID: appID, secretKey: secretKey, baseURL: baseURL,
		client: &http.Client{Timeout: 20 * time.Second},
	}, nil
}

func (c *Client) VerifyNinWithSelfie(ctx context.Context, nin, selfieBase64 string, threshold float64) (NinSelfieResult, error) {
	if threshold < 50 || threshold > 100 {
		return NinSelfieResult{}, errors.New("Dojah selfie threshold must be between 50 and 100")
	}
	cleaned := strings.TrimPrefix(selfieBase64, "data:image/jpeg;base64,")
	cleaned = strings.TrimPrefix(cleaned, "data:image/png;base64,")
	payload := map[string]any{"nin": nin, "selfie_image": cleaned, "threshold": threshold}
	var response struct {
		Error  string `json:"error"`
		Entity struct {
			ReferenceID        string `json:"reference_id"`
			SelfieVerification struct {
				Match           *bool    `json:"match"`
				ConfidenceValue *float64 `json:"confidence_value"`
			} `json:"selfie_verification"`
		} `json:"entity"`
	}
	if err := c.post(ctx, "/api/v1/kyc/nin/verify", payload, &response); err != nil {
		return NinSelfieResult{}, err
	}
	if response.Error != "" {
		return NinSelfieResult{}, fmt.Errorf("Dojah rejected the NIN verification request")
	}
	match := response.Entity.SelfieVerification.Match
	confidence := response.Entity.SelfieVerification.ConfidenceValue
	if match == nil || confidence == nil || *confidence < 0 || *confidence > 100 ||
		strings.TrimSpace(response.Entity.ReferenceID) == "" {
		return NinSelfieResult{}, errors.New("Dojah returned an incomplete NIN selfie result")
	}
	matched := *match && *confidence >= threshold
	code := "LIVENESS_FAILED"
	if matched {
		code = "VERIFIED"
	}
	return NinSelfieResult{
		Matched: matched, Confidence: *confidence,
		ReferenceID: response.Entity.ReferenceID, ProviderCode: code,
	}, nil
}

func (c *Client) VerifyBVN(ctx context.Context, bvn, firstName, lastName, dob string) (BvnResult, error) {
	query := url.Values{}
	query.Set("bvn", bvn)
	if firstName != "" {
		query.Set("first_name", firstName)
	}
	if lastName != "" {
		query.Set("last_name", lastName)
	}
	if dob != "" {
		query.Set("dob", dob)
	}
	var response struct {
		Error  string `json:"error"`
		Entity struct {
			ReferenceID string `json:"reference_id"`
			BVN         struct {
				Status *bool `json:"status"`
			} `json:"bvn"`
			FirstName struct {
				Status *bool `json:"status"`
			} `json:"first_name"`
			LastName struct {
				Status *bool `json:"status"`
			} `json:"last_name"`
		} `json:"entity"`
	}
	if err := c.get(ctx, "/api/v1/kyc/bvn?"+query.Encode(), &response); err != nil {
		return BvnResult{}, err
	}
	if response.Error != "" {
		return BvnResult{}, errors.New("Dojah rejected the BVN verification request")
	}
	if response.Entity.BVN.Status == nil || strings.TrimSpace(response.Entity.ReferenceID) == "" {
		return BvnResult{}, errors.New("Dojah returned an incomplete BVN result")
	}
	firstMatch := firstName == "" || response.Entity.FirstName.Status != nil && *response.Entity.FirstName.Status
	lastMatch := lastName == "" || response.Entity.LastName.Status != nil && *response.Entity.LastName.Status
	matched := *response.Entity.BVN.Status && firstMatch && lastMatch
	code := "BVN_MISMATCH"
	if !*response.Entity.BVN.Status {
		code = "INVALID_ID"
	} else if matched {
		code = "VERIFIED"
	}
	return BvnResult{Matched: matched, ReferenceID: response.Entity.ReferenceID, ProviderCode: code}, nil
}

func VerifyWebhookSignature(rawBody []byte, signature, webhookSecret string) bool {
	secret := strings.TrimSpace(webhookSecret)
	sig := strings.TrimSpace(signature)
	if secret == "" || sig == "" {
		return false
	}
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write(rawBody)
	expected := hex.EncodeToString(mac.Sum(nil))
	return hmac.Equal([]byte(expected), []byte(sig))
}

func ParseWebhookStatus(rawStatus string) string {
	switch strings.ToLower(strings.TrimSpace(rawStatus)) {
	case "verified", "completed", "approved", "success":
		return "verified"
	case "rejected", "failed", "declined":
		return "rejected"
	case "requires_review", "action_required":
		return "requires_review"
	case "reverification_required":
		return "reverification_required"
	case "in_progress":
		return "in_progress"
	default:
		return "pending"
	}
}

func (c *Client) get(ctx context.Context, path string, destination any) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+path, nil)
	if err != nil {
		return err
	}
	request.Header.Set("AppId", c.appID)
	request.Header.Set("Authorization", c.secretKey)
	request.Header.Set("Accept", "application/json")
	return c.do(request, destination)
}

func (c *Client) post(ctx context.Context, path string, payload any, destination any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, strings.NewReader(string(body)))
	if err != nil {
		return err
	}
	request.Header.Set("AppId", c.appID)
	request.Header.Set("Authorization", c.secretKey)
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("Accept", "application/json")
	return c.do(request, destination)
}

func (c *Client) do(request *http.Request, destination any) error {
	response, err := c.client.Do(request)
	if err != nil {
		return errors.New("Dojah request timed out or could not be reached")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return fmt.Errorf("Dojah request failed with status %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 2<<20)).Decode(destination); err != nil {
		return errors.New("Dojah returned an invalid JSON response")
	}
	return nil
}
