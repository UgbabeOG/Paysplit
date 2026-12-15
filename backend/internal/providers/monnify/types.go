package monnify

import "errors"

// ErrNotConfigured is returned when Monnify credentials are missing.
var ErrNotConfigured = errors.New("Monnify credentials are not configured")

// APIError describes a failed Monnify API call. Uncertain marks failures
// where the request may have reached the provider (e.g. a disbursement
// timeout), so callers reconcile by reference instead of retrying blindly.
type APIError struct {
	Message    string
	StatusCode int
	Code       string
	Uncertain  bool
}

func (e *APIError) Error() string {
	return e.Message
}

// IsUncertainError reports whether err is an uncertain provider failure.
func IsUncertainError(err error) bool {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return apiErr.Uncertain
	}
	return false
}

// Bank is a supported destination bank directory entry.
type Bank struct {
	Name string `json:"name"`
	Code string `json:"code"`
}

// ResolvedAccount is the holder name resolved for a bank account number.
type ResolvedAccount struct {
	AccountNumber string `json:"accountNumber"`
	AccountName   string `json:"accountName"`
	BankCode      string `json:"bankCode"`
}

// VerifiedIncomingPayment is a Monnify transaction re-checked via the API.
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

// DedicatedAccountInput requests a reserved collection account for a user.
type DedicatedAccountInput struct {
	Email     string
	FirstName string
	LastName  string
	Phone     string
	// PreferredBank is accepted for request compatibility; Monnify
	// reserved accounts are not bank-selectable per customer.
	PreferredBank string
	// CustomerCode, when set, is a previously persisted Monnify account
	// reference that is reused instead of creating a new reservation.
	// Callers persist the returned ProviderCustomerID so retries never
	// create duplicate reservations.
	CustomerCode string
}

// DedicatedAccountResult is a successfully reserved collection account.
type DedicatedAccountResult struct {
	ProviderCustomerID string
	ProviderAccountID  string
	AccountNumber      string
	AccountName        string
	BankName           string
	BankCode           string
	AssignmentStatus   string
}

// TransferRecipientInput identifies a disbursement destination.
type TransferRecipientInput struct {
	Name          string
	AccountNumber string
	BankCode      string
}

// TransferRecipientResult carries the provider recipient handle used to
// initiate a disbursement (bankCode:accountNumber for Monnify).
type TransferRecipientResult struct {
	RecipientCode string
	AccountName   string
	BankName      string
}

// InitiateTransferInput starts a disbursement to a created recipient.
type InitiateTransferInput struct {
	AmountKobo    int64
	RecipientCode string
	Reference     string
	Reason        string
}

// TransferResult is the normalized disbursement outcome.
type TransferResult struct {
	TransferCode  string
	Reference     string
	Status        string // "successful" | "failed" | "pending"
	FailureReason string
}
