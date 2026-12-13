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
	verificationID   = regexp.MustCompile(`^vs_[A-Za-z0-9]+$`)
	flowIDPattern    = regexp.MustCompile(`^vf_[A-Za-z0-9]+$`)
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

type flow struct {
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
	Fields []flowRule `json:"fields"`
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
	if apiKey == "" || flowID == "" {
		return nil, ErrNotConfigured
	}
	if !flowIDPattern.MatchString(flowID) {
		return nil, errors.New("NINJA_FLOW_ID is invalid")
	}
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
	return c != nil && c.apiKey != "" && c.flowID != ""
}

func (c *Client) FlowID() string {
	if c == nil {
		return ""
	}
	return c.flowID
}

func (c *Client) CreateVerificationLink(ctx context.Context, customerRef, firstName, lastName string) (HostedLink, error) {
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
	if selected == nil || selected.Status != "active" || selected.Sandbox != c.isSandbox() ||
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
	if !c.IsConfigured() {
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
		return fmt.Errorf("Ninja request failed with status %d", response.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 2<<20)).Decode(destination); err != nil {
		return errors.New("Ninja returned an invalid JSON response")
	}
	return nil
}
