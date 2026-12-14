package ninja

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

var (
	ErrNotConfigured = errors.New("Ninja KYC credentials are not configured")
	ninPattern       = regexp.MustCompile(`^\d{11}$`)
	verificationID   = regexp.MustCompile(`^vs_[A-Za-z0-9]+$`)
	flowIDPattern    = regexp.MustCompile(`^vf_[A-Za-z0-9]+$`)
	errorToken       = regexp.MustCompile(`^[A-Za-z0-9_-]{1,64}$`)
)

type Client struct {
	apiKey  string
	flowID  string
	baseURL string
	client  *http.Client
}

type HostedLink struct {
	ID        string
	URL       string
	ExpiresAt time.Time
}

type Verification struct {
	ID            string
	FlowID        string
	CustomerRef   string
	Status        string
	Outcome       string
	FaceScore     *float64
	LivenessScore *float64
}

type NINVerification struct {
	Found          bool
	Verified       bool
	Status         string
	Recommendation string
	Score          *float64
}

type flow struct {
	Name              string    `json:"name"`
	ID                string    `json:"id"`
	Status            string    `json:"status"`
	Sandbox           bool      `json:"sandbox"`
	IDTypes           []string  `json:"id_types"`
	Rules             flowRules `json:"rules"`
	SelfieRequired    bool      `json:"selfie_required"`
	LivenessRequired  bool      `json:"liveness_required"`
	SelfieThreshold   float64   `json:"selfie_threshold"`
	LivenessThreshold float64   `json:"liveness_threshold"`
}

type flowRules struct {
	AllowTransposedNames bool       `json:"allow_transposed_names"`
	AcceptScore          float64    `json:"accept_score"`
	ReviewScore          float64    `json:"review_score"`
	Fields               []flowRule `json:"fields"`
}

type flowRule struct {
	Field    string `json:"field"`
	Match    string `json:"match"`
	Source   string `json:"source"`
	Required bool   `json:"required"`
}

type verificationResponse struct {
	ID            string   `json:"id"`
	FlowID        string   `json:"flow_id"`
	CustomerRef   string   `json:"customer_ref"`
	Status        string   `json:"status"`
	Outcome       *string  `json:"outcome"`
	FaceScore     *float64 `json:"face_score"`
	LivenessScore *float64 `json:"liveness_score"`
}

func NewClient(apiKey, flowID, baseURL string) (*Client, error) {
	apiKey = strings.TrimSpace(apiKey)
	flowID = strings.TrimSpace(flowID)
	if apiKey == "" {
		return nil, ErrNotConfigured
	}
	if flowID != "" && !flowIDPattern.MatchString(flowID) {
		return nil, errors.New("NINJA_FLOW_ID is invalid")
	}
	return newAPIClient(apiKey, flowID, baseURL)
}

func newAPIClient(apiKey, flowID, baseURL string) (*Client, error) {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		baseURL = "https://api.ninja.boucloud.io"
	}
	parsed, err := url.ParseRequestURI(baseURL)
	if err != nil || parsed.Host == "" ||
		(parsed.Scheme != "https" && !(parsed.Scheme == "http" && (parsed.Hostname() == "127.0.0.1" || parsed.Hostname() == "localhost"))) {
		return nil, errors.New("NINJA_BASE_URL must be an HTTPS URL")
	}
	host := parsed.Hostname()
	if host != "localhost" && host != "127.0.0.1" &&
		host != "api.ninja.boucloud.io" && host != "api.sandbox.ninja.boucloud.io" {
		return nil, errors.New("NINJA_BASE_URL must use a trusted Ninja API host")
	}
	return &Client{
		apiKey: apiKey, flowID: flowID, baseURL: baseURL,
		client: &http.Client{Timeout: 20 * time.Second},
	}, nil
}

func (c *Client) IsConfigured() bool {
	return c != nil && c.apiKey != ""
}

func (c *Client) HasHostedFlow() bool {
	return c != nil && c.apiKey != "" && c.flowID != ""
}

func (c *Client) FlowID() string {
	if c == nil {
		return ""
	}
	return c.flowID
}

func (c *Client) VerifyNIN(ctx context.Context, nin, firstName, lastName string) (NINVerification, error) {
	if !c.IsConfigured() {
		return NINVerification{}, ErrNotConfigured
	}
	nin = strings.TrimSpace(nin)
	firstName = strings.TrimSpace(firstName)
	lastName = strings.TrimSpace(lastName)
	if !ninPattern.MatchString(nin) {
		return NINVerification{}, errors.New("NIN must contain exactly 11 digits")
	}
	if firstName == "" || lastName == "" || len(firstName) > 100 || len(lastName) > 100 {
		return NINVerification{}, errors.New("NIN verification requires valid account first and last names")
	}
	payload := map[string]string{
		"idType":    "nin",
		"mode":      "verify",
		"idNumber":  nin,
		"firstName": firstName,
		"lastName":  lastName,
	}
	var response struct {
		Found          *bool    `json:"found"`
		Verified       *bool    `json:"verified"`
		Status         string   `json:"status"`
		Recommendation string   `json:"recommendation"`
		Score          *float64 `json:"score"`
	}
	if err := c.request(ctx, http.MethodPost, "/api/identity/identify", payload, &response); err != nil {
		return NINVerification{}, err
	}
	if response.Found == nil || response.Verified == nil {
		return NINVerification{}, errors.New("Ninja returned an invalid NIN verification result")
	}
	if !*response.Found {
		if *response.Verified || (response.Status != "" && response.Status != "not_found" && response.Status != "suspended") {
			return NINVerification{}, errors.New("Ninja returned an invalid NIN verification result")
		}
		return NINVerification{Status: response.Status}, nil
	}
	if response.Score == nil || *response.Score < 0 || *response.Score > 1 ||
		(response.Status != "" && response.Status != "found") ||
		(response.Recommendation != "accept" && response.Recommendation != "review" && response.Recommendation != "reject") ||
		(*response.Verified != (response.Recommendation == "accept")) {
		return NINVerification{}, errors.New("Ninja returned an invalid NIN verification result")
	}
	return NINVerification{
		Found: true, Verified: *response.Verified, Status: response.Status,
		Recommendation: response.Recommendation, Score: response.Score,
	}, nil
}

func (c *Client) CreateVerificationLink(ctx context.Context, customerRef, firstName, lastName string) (HostedLink, error) {
	if !c.HasHostedFlow() {
		return HostedLink{}, errors.New("Ninja Hosted KYC flow is not configured")
	}
	if strings.TrimSpace(customerRef) == "" || strings.TrimSpace(firstName) == "" || strings.TrimSpace(lastName) == "" {
		return HostedLink{}, errors.New("Ninja verification requires a customer reference and full name")
	}
	if err := c.validateFlow(ctx); err != nil {
		return HostedLink{}, err
	}

	path := "/api/flows/" + url.PathEscape(c.flowID) + "/links"
	payload := map[string]any{
		"customer_name": strings.TrimSpace(firstName) + " " + strings.TrimSpace(lastName),
		"customer_ref":  customerRef,
		"values": map[string]string{
			"first_name": strings.TrimSpace(firstName),
			"last_name":  strings.TrimSpace(lastName),
		},
		"ttl_hours":  24,
		"send_email": false,
	}
	var response struct {
		ID        string    `json:"id"`
		URL       string    `json:"url"`
		Sandbox   bool      `json:"sandbox"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	if err := c.request(ctx, http.MethodPost, path, payload, &response); err != nil {
		return HostedLink{}, err
	}
	if !verificationID.MatchString(response.ID) || response.ExpiresAt.IsZero() ||
		response.Sandbox != c.isSandbox() || !trustedHostedURL(response.URL) {
		return HostedLink{}, errors.New("Ninja returned an invalid hosted verification link")
	}
	return HostedLink{ID: response.ID, URL: response.URL, ExpiresAt: response.ExpiresAt}, nil
}

func (c *Client) GetVerification(ctx context.Context, id string) (Verification, error) {
	if !c.HasHostedFlow() {
		return Verification{}, errors.New("Ninja Hosted KYC flow is not configured")
	}
	if !verificationID.MatchString(id) {
		return Verification{}, errors.New("invalid Ninja verification reference")
	}
	var response verificationResponse
	if err := c.request(ctx, http.MethodGet, "/api/verifications/"+url.PathEscape(id), nil, &response); err != nil {
		return Verification{}, err
	}
	if response.ID != id || strings.TrimSpace(response.CustomerRef) == "" ||
		response.FlowID != c.flowID || !validVerificationStatus(response.Status) ||
		!validScore(response.FaceScore) || !validScore(response.LivenessScore) {
		return Verification{}, errors.New("Ninja returned an invalid verification result")
	}
	outcome := ""
	if response.Outcome != nil {
		outcome = *response.Outcome
		if !validOutcome(outcome) {
			return Verification{}, errors.New("Ninja returned an invalid verification outcome")
		}
	}
	return Verification{
		ID: response.ID, FlowID: response.FlowID, CustomerRef: response.CustomerRef,
		Status: response.Status, Outcome: outcome,
		FaceScore: response.FaceScore, LivenessScore: response.LivenessScore,
	}, nil
}

func (c *Client) validateFlow(ctx context.Context) error {
	if !c.HasHostedFlow() {
		return errors.New("Ninja Hosted KYC flow is not configured")
	}
	var flows []flow
	if err := c.request(ctx, http.MethodGet, "/api/flows?limit=100", nil, &flows); err != nil {
		return err
	}
	var selected *flow
	for i := range flows {
		if flows[i].ID == c.flowID {
			if selected != nil {
				return errors.New("Ninja returned duplicate configured flows")
			}
			selected = &flows[i]
		}
	}
	if selected == nil {
		return errors.New("configured Ninja flow must be active and require NIN, name matching, selfie, and liveness")
	}
	return validateFlow(selected, c.isSandbox())
}

func validateFlow(selected *flow, sandbox bool) error {
	if selected.Status != "active" || selected.Sandbox != sandbox ||
		len(selected.IDTypes) != 1 || selected.IDTypes[0] != "nin" ||
		!selected.SelfieRequired || !selected.LivenessRequired ||
		selected.SelfieThreshold < 85 || selected.SelfieThreshold > 100 ||
		selected.LivenessThreshold < 90 || selected.LivenessThreshold > 100 ||
		!requiredNameRule(selected.Rules.Fields, "first_name") ||
		!requiredNameRule(selected.Rules.Fields, "last_name") {
		return errors.New("configured Ninja flow must be active and require NIN, name matching, selfie, and liveness")
	}
	return nil
}

func (c *Client) isSandbox() bool {
	parsed, err := url.Parse(c.baseURL)
	return err == nil && parsed.Hostname() == "api.sandbox.ninja.boucloud.io"
}

func requiredNameRule(rules []flowRule, field string) bool {
	for _, rule := range rules {
		if rule.Field == field && rule.Required && rule.Source == "business" &&
			(rule.Match == "exact" || rule.Match == "exact_ci") {
			return true
		}
	}
	return false
}

func trustedHostedURL(raw string) bool {
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Host != "www.ninja.ng" ||
		parsed.Path != "/kyc/" || parsed.User != nil || parsed.Fragment != "" {
		return false
	}
	return strings.TrimSpace(parsed.Query().Get("t")) != ""
}

func validVerificationStatus(status string) bool {
	switch status {
	case "pending", "opened", "id_submitted", "completed", "failed", "cancelled", "expired":
		return true
	default:
		return false
	}
}

func validOutcome(outcome string) bool {
	switch outcome {
	case "verified", "review", "mismatch", "not_found", "underage", "face_mismatch", "liveness_failed":
		return true
	default:
		return false
	}
}

func validScore(score *float64) bool {
	return score == nil || (*score >= 0 && *score <= 100)
}

func (c *Client) request(ctx context.Context, method, path string, payload, destination any) error {
	if c == nil || c.apiKey == "" {
		return ErrNotConfigured
	}
	var body io.Reader
	if payload != nil {
		encoded, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		body = strings.NewReader(string(encoded))
	}
	request, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return err
	}
	request.Header.Set("Authorization", "Bearer "+c.apiKey)
	request.Header.Set("Accept", "application/json")
	if payload != nil {
		request.Header.Set("Content-Type", "application/json")
	}
	response, err := c.client.Do(request)
	if err != nil {
		return errors.New("Ninja request timed out or could not be reached")
	}
	defer response.Body.Close()
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		var providerError struct {
			Type string `json:"type"`
			Code string `json:"code"`
		}
		_ = json.NewDecoder(io.LimitReader(response.Body, 4<<10)).Decode(&providerError)
		details := ""
		if errorToken.MatchString(providerError.Type) {
			details += " type=" + providerError.Type
		}
		if errorToken.MatchString(providerError.Code) {
			details += " code=" + providerError.Code
		}
		return fmt.Errorf("Ninja %s %s failed with status %d%s", method, path, response.StatusCode, details)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 2<<20)).Decode(destination); err != nil {
		return errors.New("Ninja returned an invalid JSON response")
	}
	return nil
}
