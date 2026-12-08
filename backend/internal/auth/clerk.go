package auth

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/mail"
	"net/url"
	"strings"
	"sync"
	"time"
)

const maxTokenSize = 16 * 1024

type Claims struct {
	Subject string
	Email   string
}

type ClerkUser struct {
	ID            string
	Email         string
	EmailVerified bool
	FirstName     string
	LastName      string
	Phone         string
}

type UserDirectory interface {
	GetUser(context.Context, string) (ClerkUser, error)
}

type ClerkClient struct {
	secretKey string
	baseURL   string
	client    *http.Client
}

func NewClerkClient(secretKey string) (*ClerkClient, error) {
	secretKey = strings.TrimSpace(secretKey)
	if secretKey == "" {
		return nil, errors.New("Clerk secret key is required")
	}
	return &ClerkClient{
		secretKey: secretKey,
		baseURL:   "https://api.clerk.com/v1",
		client:    &http.Client{Timeout: 5 * time.Second},
	}, nil
}

func (c *ClerkClient) GetUser(ctx context.Context, subject string) (ClerkUser, error) {
	request, err := http.NewRequestWithContext(
		ctx,
		http.MethodGet,
		c.baseURL+"/users/"+url.PathEscape(subject),
		nil,
	)
	if err != nil {
		return ClerkUser{}, fmt.Errorf("create Clerk user request: %w", err)
	}
	request.Header.Set("Authorization", "Bearer "+c.secretKey)
	request.Header.Set("Accept", "application/json")
	response, err := c.client.Do(request)
	if err != nil {
		return ClerkUser{}, fmt.Errorf("request Clerk user: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ClerkUser{}, fmt.Errorf("Clerk user lookup returned status %d", response.StatusCode)
	}

	var payload struct {
		ID                    string `json:"id"`
		FirstName             string `json:"first_name"`
		LastName              string `json:"last_name"`
		PrimaryEmailAddressID string `json:"primary_email_address_id"`
		PrimaryPhoneNumberID  string `json:"primary_phone_number_id"`
		EmailAddresses        []struct {
			ID           string `json:"id"`
			EmailAddress string `json:"email_address"`
			Verification struct {
				Status string `json:"status"`
			} `json:"verification"`
		} `json:"email_addresses"`
		PhoneNumbers []struct {
			ID          string `json:"id"`
			PhoneNumber string `json:"phone_number"`
		} `json:"phone_numbers"`
	}
	decoder := json.NewDecoder(io.LimitReader(response.Body, 1<<20))
	if err := decoder.Decode(&payload); err != nil {
		return ClerkUser{}, fmt.Errorf("decode Clerk user response: %w", err)
	}
	if payload.ID != subject {
		return ClerkUser{}, errors.New("Clerk user response subject mismatch")
	}

	var user ClerkUser
	user.ID = payload.ID
	user.FirstName = strings.TrimSpace(payload.FirstName)
	user.LastName = strings.TrimSpace(payload.LastName)
	for _, address := range payload.EmailAddresses {
		if address.ID != payload.PrimaryEmailAddressID {
			continue
		}
		parsed, err := mail.ParseAddress(address.EmailAddress)
		if err != nil || !strings.EqualFold(parsed.Address, address.EmailAddress) {
			return ClerkUser{}, errors.New("Clerk primary email address is invalid")
		}
		user.Email = strings.ToLower(parsed.Address)
		user.EmailVerified = address.Verification.Status == "verified"
		break
	}
	if user.Email == "" {
		return ClerkUser{}, errors.New("Clerk user has no primary email address")
	}
	for _, phone := range payload.PhoneNumbers {
		if phone.ID == payload.PrimaryPhoneNumberID {
			user.Phone = strings.TrimSpace(phone.PhoneNumber)
			break
		}
	}
	return user, nil
}

type Verifier struct {
	issuer   string
	audience string
	jwksURL  string
	client   *http.Client
	mu       sync.Mutex
	keys     map[string]*rsa.PublicKey
	expires  time.Time
}

func NewVerifier(issuer, audience, jwksURL string) (*Verifier, error) {
	if strings.TrimSpace(issuer) == "" || strings.TrimSpace(jwksURL) == "" {
		return nil, errors.New("Clerk issuer and JWKS URL are required")
	}
	return &Verifier{
		issuer:   strings.TrimRight(issuer, "/"),
		audience: strings.TrimSpace(audience),
		jwksURL:  jwksURL,
		client:   &http.Client{Timeout: 5 * time.Second},
	}, nil
}

func (v *Verifier) Verify(ctx context.Context, token string) (Claims, error) {
	if len(token) == 0 || len(token) > maxTokenSize {
		return Claims{}, errors.New("invalid token size")
	}
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		return Claims{}, errors.New("malformed token")
	}
	headerBytes, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		return Claims{}, errors.New("malformed token header")
	}
	var header struct {
		Algorithm string `json:"alg"`
		KeyID     string `json:"kid"`
	}
	if err := json.Unmarshal(headerBytes, &header); err != nil || header.Algorithm != "RS256" || header.KeyID == "" {
		return Claims{}, errors.New("unsupported token signing method")
	}
	key, err := v.key(ctx, header.KeyID)
	if err != nil {
		return Claims{}, err
	}
	signature, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		return Claims{}, errors.New("malformed token signature")
	}
	digest := sha256.Sum256([]byte(parts[0] + "." + parts[1]))
	if err := rsa.VerifyPKCS1v15(key, crypto.SHA256, digest[:], signature); err != nil {
		return Claims{}, errors.New("invalid token signature")
	}

	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return Claims{}, errors.New("malformed token claims")
	}
	var claims struct {
		Subject   string          `json:"sub"`
		Issuer    string          `json:"iss"`
		Email     string          `json:"email"`
		Audience  json.RawMessage `json:"aud"`
		Expires   json.Number     `json:"exp"`
		NotBefore json.Number     `json:"nbf"`
	}
	decoder := json.NewDecoder(strings.NewReader(string(payload)))
	decoder.UseNumber()
	if err := decoder.Decode(&claims); err != nil {
		return Claims{}, errors.New("malformed token claims")
	}
	if claims.Subject == "" || strings.TrimRight(claims.Issuer, "/") != v.issuer {
		return Claims{}, errors.New("invalid token issuer or subject")
	}
	exp, err := claims.Expires.Int64()
	if err != nil || time.Now().Unix() >= exp {
		return Claims{}, errors.New("token is expired or has no expiration")
	}
	if claims.NotBefore != "" {
		nbf, err := claims.NotBefore.Int64()
		if err != nil || time.Now().Unix() < nbf {
			return Claims{}, errors.New("token is not yet valid")
		}
	}
	if v.audience != "" && !containsAudience(claims.Audience, v.audience) {
		return Claims{}, errors.New("token audience mismatch")
	}
	return Claims{Subject: claims.Subject, Email: strings.ToLower(strings.TrimSpace(claims.Email))}, nil
}

func (v *Verifier) key(ctx context.Context, keyID string) (*rsa.PublicKey, error) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if time.Now().Before(v.expires) {
		if key := v.keys[keyID]; key != nil {
			return key, nil
		}
		return nil, errors.New("token signing key was not found")
	}
	if err := v.refresh(ctx); err != nil {
		return nil, err
	}
	if key := v.keys[keyID]; key != nil {
		return key, nil
	}
	return nil, errors.New("token signing key was not found")
}

func (v *Verifier) refresh(ctx context.Context) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, v.jwksURL, nil)
	if err != nil {
		return fmt.Errorf("create Clerk key request: %w", err)
	}
	response, err := v.client.Do(request)
	if err != nil {
		return fmt.Errorf("fetch Clerk signing keys: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("fetch Clerk signing keys: unexpected status %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return fmt.Errorf("read Clerk signing keys: %w", err)
	}
	var document struct {
		Keys []struct {
			KeyID     string `json:"kid"`
			KeyType   string `json:"kty"`
			Algorithm string `json:"alg"`
			Use       string `json:"use"`
			Modulus   string `json:"n"`
			Exponent  string `json:"e"`
		} `json:"keys"`
	}
	if err := json.Unmarshal(body, &document); err != nil {
		return fmt.Errorf("parse Clerk signing keys: %w", err)
	}
	keys := make(map[string]*rsa.PublicKey, len(document.Keys))
	for _, jwk := range document.Keys {
		if jwk.KeyID == "" || jwk.KeyType != "RSA" || (jwk.Algorithm != "" && jwk.Algorithm != "RS256") || (jwk.Use != "" && jwk.Use != "sig") {
			continue
		}
		modulus, errN := base64.RawURLEncoding.DecodeString(jwk.Modulus)
		exponent, errE := base64.RawURLEncoding.DecodeString(jwk.Exponent)
		if errN != nil || errE != nil || len(exponent) == 0 || len(exponent) > 4 {
			continue
		}
		e := 0
		for _, b := range exponent {
			e = e<<8 | int(b)
		}
		n := new(big.Int).SetBytes(modulus)
		if n.Sign() <= 0 || e < 3 || e%2 == 0 {
			continue
		}
		keys[jwk.KeyID] = &rsa.PublicKey{N: n, E: e}
	}
	if len(keys) == 0 {
		return errors.New("Clerk returned no usable RSA signing keys")
	}
	v.keys = keys
	v.expires = time.Now().Add(5 * time.Minute)
	return nil
}

func containsAudience(raw json.RawMessage, expected string) bool {
	if len(raw) == 0 {
		return false
	}
	var one string
	if json.Unmarshal(raw, &one) == nil {
		return one == expected
	}
	var many []string
	if json.Unmarshal(raw, &many) != nil {
		return false
	}
	for _, candidate := range many {
		if candidate == expected {
			return true
		}
	}
	return false
}
