package httpapi

import (
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	kystore "github.com/UgbabeOG/Paysplit/backend/internal/kyc"
	"github.com/UgbabeOG/Paysplit/backend/internal/notifications"
)

var (
	datePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	ninPattern  = regexp.MustCompile(`^\d{11}$`)
)

func validateDateOfBirth(value string) error {
	value = strings.TrimSpace(value)
	if !datePattern.MatchString(value) {
		return errors.New("Date of birth must use YYYY-MM-DD")
	}
	date, err := time.Parse("2006-01-02", value)
	if err != nil {
		return errors.New("Invalid date of birth")
	}
	now := time.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	if date.After(today) {
		return errors.New("Date of birth cannot be in the future")
	}
	return nil
}

type kycStatusResponse struct {
	Status                  string     `json:"status"`
	KYCRegion               string     `json:"kycRegion"`
	NGIDType                string     `json:"ngIdType"`
	ProviderCode            string     `json:"providerCode"`
	ProviderCodeExplanation string     `json:"providerCodeExplanation"`
	NinMasked               string     `json:"ninMasked"`
	BvnMasked               string     `json:"bvnMasked"`
	DocumentType            string     `json:"documentType"`
	DocumentMasked          string     `json:"documentMasked"`
	DOB                     string     `json:"dob"`
	DOBVerificationStatus   string     `json:"dobVerificationStatus"`
	LivenessStatus          string     `json:"livenessStatus"`
	LivenessConfidence      *float64   `json:"livenessConfidence"`
	Provider                string     `json:"provider"`
	ProviderReference       string     `json:"providerReference"`
	RejectionReason         string     `json:"rejectionReason"`
	VerifiedAt              *time.Time `json:"verifiedAt"`
	UpdatedAt               time.Time  `json:"updatedAt"`
	NinjaConfigured         bool       `json:"ninjaConfigured"`
}

func (s *Server) getKYCStatus(w http.ResponseWriter, r *http.Request) {
	var status kycStatusResponse
	var country string
	var livenessConfidence pgtype.Numeric
	err := s.database.QueryRow(r.Context(), `
		SELECT COALESCE(k.status, 'unverified'),
		       COALESCE(k.kyc_region, CASE WHEN u.country = 'NG' THEN 'NG' ELSE 'INTL' END),
		       COALESCE(k.ng_id_type, 'both'),
		       COALESCE(k.provider_code, ''),
		       COALESCE(k.nin_masked, ''),
		       COALESCE(k.bvn_masked, ''),
		       COALESCE(k.document_type, ''),
		       COALESCE(k.document_masked, ''),
		       COALESCE(u.date_of_birth::text, NULLIF(k.dob, ''), ''),
		       COALESCE(k.dob_verification_status, 'not_returned'),
		       COALESCE(k.liveness_status, 'not_started'),
		       k.liveness_confidence,
		       COALESCE(k.provider, 'ninja'),
		       COALESCE(k.provider_reference, ''),
		       COALESCE(k.rejection_reason, ''),
		       k.verified_at,
		       COALESCE(k.updated_at, u.updated_at),
		       u.country
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.id = $1`,
		requestUserID(r),
	).Scan(
		&status.Status, &status.KYCRegion, &status.NGIDType, &status.ProviderCode,
		&status.NinMasked, &status.BvnMasked, &status.DocumentType, &status.DocumentMasked,
		&status.DOB, &status.DOBVerificationStatus, &status.LivenessStatus, &livenessConfidence,
		&status.Provider, &status.ProviderReference, &status.RejectionReason,
		&status.VerifiedAt, &status.UpdatedAt, &country,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "KYC status is not available"})
		return
	}
	if err != nil {
		s.logger.Error("kyc_status_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load KYC status"})
		return
	}
	status.NinjaConfigured = s.ninja != nil && s.ninja.IsConfigured()
	status.ProviderCodeExplanation = kystore.ExplainProviderCode(status.ProviderCode)
	if livenessConfidence.Valid {
		if value, err := livenessConfidence.Float64Value(); err == nil && value.Valid {
			confidence := value.Float64
			status.LivenessConfidence = &confidence
		}
	}
	writeJSON(w, http.StatusOK, status)
}

type kycInitiateRequest struct {
	KYCRegion      string `json:"kycRegion"`
	NGIDType       string `json:"ngIdType"`
	NIN            string `json:"nin"`
	BVN            string `json:"bvn"`
	DOB            string `json:"dob"`
	SelfieBase64   string `json:"selfieBase64"`
	Country        string `json:"country"`
	DocumentType   string `json:"documentType"`
	DocumentNumber string `json:"documentNumber"`
}

func (s *Server) initiateKYC(w http.ResponseWriter, r *http.Request) {
	var input kycInitiateRequest
	if !decodeLargeRequest(w, r, &input, 6<<20) {
		return
	}
	input.KYCRegion = strings.ToUpper(strings.TrimSpace(input.KYCRegion))
	if input.KYCRegion == "" {
		input.KYCRegion = "NG"
	}

	if input.KYCRegion != "NG" && input.KYCRegion != "INTL" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid KYC region"})
		return
	}
	input.DOB = strings.TrimSpace(input.DOB)
	if err := validateDateOfBirth(input.DOB); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if _, err := s.database.Exec(r.Context(), `
		UPDATE users SET date_of_birth = $1::date, updated_at = NOW() WHERE id = $2`,
		input.DOB, requestUserID(r)); err != nil {
		s.logger.Error("kyc_profile_dob_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to save date of birth"})
		return
	}
	if input.KYCRegion == "INTL" {
		s.initiateInternationalKYC(w, r, input)
		return
	}
	s.initiateNigeriaKYC(w, r, input)
}

func (s *Server) initiateInternationalKYC(w http.ResponseWriter, r *http.Request, input kycInitiateRequest) {
	if !s.kycSecretsOK {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Secure KYC storage is not configured"})
		return
	}
	input.SelfieBase64 = strings.TrimSpace(input.SelfieBase64)
	if len(input.SelfieBase64) < 50 || len(input.SelfieBase64) > 5<<20 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "A valid live camera selfie is required"})
		return
	}
	cleanedSelfie := input.SelfieBase64
	if comma := strings.Index(cleanedSelfie, ","); comma >= 0 {
		cleanedSelfie = cleanedSelfie[comma+1:]
	}
	if _, err := base64.StdEncoding.DecodeString(cleanedSelfie); err != nil {
		if _, rawErr := base64.RawStdEncoding.DecodeString(cleanedSelfie); rawErr != nil {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid selfie encoding"})
			return
		}
	}
	if strings.Trim(cleanedSelfie, " \t\r\n") != cleanedSelfie {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid selfie encoding"})
		return
	}
	input.DocumentType = strings.TrimSpace(strings.ToLower(input.DocumentType))
	input.DocumentNumber = strings.TrimSpace(input.DocumentNumber)
	input.Country = strings.ToUpper(strings.TrimSpace(input.Country))
	if input.DocumentType != "passport" && input.DocumentType != "national_id" && input.DocumentType != "drivers_license" ||
		len(input.DocumentNumber) < 4 || len(input.DocumentNumber) > 40 ||
		(input.Country != "" && len(input.Country) != 2) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid international KYC submission"})
		return
	}
	encrypted, err := s.kycSecrets.Encrypt(input.DocumentNumber)
	if err != nil {
		s.logger.Error("kyc_document_encrypt_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to securely store KYC details"})
		return
	}
	uid := requestUserID(r)
	_, err = s.database.Exec(r.Context(), `
		INSERT INTO kyc_records (
			user_id, status, kyc_region, document_type, document_masked, document_encrypted,
			dob, dob_verification_status, liveness_status, provider, provider_code, rejection_reason
		)
		VALUES ($1, 'pending', 'INTL', $2, $3, $4, $5, 'not_returned', 'submitted', 'manual_intl_review', 'PENDING_MANUAL_REVIEW', '')
		ON CONFLICT (user_id) DO UPDATE SET
			status = 'pending',
			kyc_region = 'INTL',
			document_type = EXCLUDED.document_type,
			document_masked = EXCLUDED.document_masked,
			document_encrypted = EXCLUDED.document_encrypted,
			dob = EXCLUDED.dob,
			dob_verification_status = 'not_returned',
			liveness_status = 'submitted',
			provider = 'manual_intl_review',
			provider_code = 'PENDING_MANUAL_REVIEW',
			rejection_reason = '',
			verified_at = NULL,
			updated_at = NOW()`,
		uid, input.DocumentType, kystore.Mask(input.DocumentNumber), encrypted, input.DOB,
	)
	if err != nil {
		s.logger.Error("kyc_international_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store KYC submission"})
		return
	}
	if input.Country != "" {
		_, _ = s.database.Exec(r.Context(), `UPDATE users SET country = $1, updated_at = NOW() WHERE id = $2`, input.Country, uid)
	}
	var userEmail string
	if s.database.QueryRow(r.Context(), `SELECT email FROM users WHERE id = $1`, uid).Scan(&userEmail) == nil && s.notifier != nil {
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   uid,
			Email:    userEmail,
			Category: "kyc_submitted",
			Title:    "International KYC Submitted",
			Message:  "Your international identity document and liveness selfie are under manual compliance review.",
		})
	}
	writeJSON(w, http.StatusAccepted, map[string]any{
		"status": "pending", "kycRegion": "INTL", "documentType": input.DocumentType,
		"documentMasked": kystore.Mask(input.DocumentNumber), "livenessStatus": "submitted",
		"message": "International KYC and liveness capture are awaiting manual compliance review.",
	})
}

func (s *Server) initiateNigeriaKYC(w http.ResponseWriter, r *http.Request, input kycInitiateRequest) {
	input.NGIDType = strings.ToLower(strings.TrimSpace(input.NGIDType))
	if input.NGIDType == "" {
		input.NGIDType = "nin"
	}
	input.NIN = strings.TrimSpace(input.NIN)
	if input.NGIDType != "nin" || strings.TrimSpace(input.BVN) != "" || !ninPattern.MatchString(input.NIN) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Enter a valid 11-digit NIN"})
		return
	}
	if s.ninja == nil || !s.ninja.IsConfigured() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Ninja KYC verification is not configured"})
		return
	}

	uid := requestUserID(r)
	var firstName, lastName string
	if err := s.database.QueryRow(r.Context(), `SELECT first_name, last_name FROM users WHERE id = $1`, uid).
		Scan(&firstName, &lastName); err != nil {
		s.logger.Error("ninja_kyc_user_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to complete KYC submission"})
		return
	}
	firstName = strings.TrimSpace(firstName)
	lastName = strings.TrimSpace(lastName)
	if firstName == "" || lastName == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Add your first and last name to your profile before NIN verification"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	result, err := s.ninja.VerifyNIN(ctx, input.NIN, firstName, lastName)
	if err != nil {
		s.logger.Error("ninja_nin_verification_failed", "error", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "NIN verification is temporarily unavailable"})
		return
	}

	status, providerCode, rejectionReason := "rejected", "NIN_NOT_FOUND", "Ninja could not find this NIN"
	if result.Found {
		switch {
		case result.Verified:
			status, providerCode, rejectionReason = "verified", "VERIFIED", ""
		case result.Recommendation == "review":
			status, providerCode, rejectionReason = "requires_review", "REVIEW", "Ninja requires additional identity review"
		default:
			providerCode, rejectionReason = "NIN_MISMATCH", "The NIN did not match the name on your PaySplit profile"
		}
	} else if result.Status == "suspended" {
		providerCode, rejectionReason = "NIN_SUSPENDED", "Ninja reported this NIN as suspended"
	}
	ninHash := ""
	if s.kycSecretsOK {
		ninHash = s.kycSecrets.Fingerprint(input.NIN)
	}
	ninMasked := kystore.Mask(input.NIN)
	_, err = s.database.Exec(r.Context(), `
		INSERT INTO kyc_records (
			user_id, status, kyc_region, ng_id_type, nin_masked, nin_encrypted, nin_hash,
			bvn_masked, bvn_encrypted, bvn_hash, document_type, document_masked, document_encrypted,
			dob, dob_verification_status, liveness_status, liveness_confidence, provider, provider_reference, provider_code,
			rejection_reason, verified_at
		)
		VALUES ($1, $2, 'NG', 'nin', $3, '', $4, '', '', '', '', '', '', $7, 'not_returned', 'not_started', NULL, 'ninja', '', $5, $6, CASE WHEN $2 = 'verified' THEN NOW() ELSE NULL END)
		ON CONFLICT (user_id) DO UPDATE SET
			status = EXCLUDED.status,
			kyc_region = 'NG',
			ng_id_type = 'nin',
			nin_masked = EXCLUDED.nin_masked,
			nin_encrypted = '',
			nin_hash = EXCLUDED.nin_hash,
			bvn_masked = '',
			bvn_encrypted = '',
			bvn_hash = '',
			document_type = '',
			document_masked = '',
			document_encrypted = '',
			dob = EXCLUDED.dob,
			dob_verification_status = 'not_returned',
			liveness_status = 'not_started',
			liveness_confidence = NULL,
			provider = 'ninja',
			provider_reference = '',
			provider_code = EXCLUDED.provider_code,
			rejection_reason = EXCLUDED.rejection_reason,
			verified_at = EXCLUDED.verified_at,
			updated_at = NOW()`,
		uid, status, ninMasked, ninHash, providerCode, rejectionReason, strings.TrimSpace(input.DOB),
	)
	if err != nil {
		s.logger.Error("kyc_nigeria_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store KYC submission"})
		return
	}
	if status == "verified" && s.splits != nil {
		if err := s.splits.EnqueueHeldSalaryCycles(r.Context(), uid); err != nil {
			s.logger.Error("held_salary_cycle_enqueue_failed", "user_id", uid, "error", err)
		}
	}
	message := "Your NIN could not be verified. Check it and your profile name, then try again."
	if status == "verified" {
		message = "Your NIN and profile-name match were verified. Liveness is not collected for this check."
	} else if status == "requires_review" {
		message = "Your NIN needs additional review before financial actions can be enabled."
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": status, "kycRegion": "NG", "ngIdType": "nin",
		"ninMasked": ninMasked, "provider": "ninja", "providerCode": providerCode,
		"providerCodeExplanation": kystore.ExplainProviderCode(providerCode),
		"rejectionReason":         rejectionReason, "livenessStatus": "not_started",
		"message": message,
	})
}

func (s *Server) callbackKYC(w http.ResponseWriter, r *http.Request) {
	if s.ninja == nil || !s.ninja.HasHostedFlow() {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Ninja KYC verification is not configured"})
		return
	}
	uid := requestUserID(r)
	var provider, reference string
	if err := s.database.QueryRow(r.Context(), `
		SELECT provider, COALESCE(provider_reference, '')
		FROM kyc_records WHERE user_id = $1`,
		uid,
	).Scan(&provider, &reference); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "No Ninja verification is available to refresh"})
			return
		}
		s.logger.Error("ninja_kyc_status_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to refresh KYC status"})
		return
	}
	if provider != "ninja" || strings.TrimSpace(reference) == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "No Ninja verification is available to refresh"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	result, err := s.ninja.GetVerification(ctx, reference)
	if err != nil {
		s.logger.Error("ninja_kyc_status_fetch_failed", "error", err)
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Ninja verification status could not be confirmed"})
		return
	}
	if result.CustomerRef != uid {
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Ninja verification reference did not match this account"})
		return
	}

	status, livenessStatus, providerCode, rejectionReason := "in_progress", "submitted", "PENDING", ""
	switch result.Status {
	case "completed":
		switch result.Outcome {
		case "verified":
			status, livenessStatus, providerCode = "verified", "passed", "VERIFIED"
		case "review":
			status, providerCode, rejectionReason = "requires_review", "REVIEW", "Ninja requires additional compliance review"
		case "mismatch":
			status, providerCode, rejectionReason = "rejected", "NIN_MISMATCH", "Identity details did not match the submitted NIN"
		case "not_found":
			status, providerCode, rejectionReason = "rejected", "INVALID_ID", "Ninja could not find this identity"
		case "underage":
			status, providerCode, rejectionReason = "rejected", "UNDERAGE", "The identity does not meet the minimum age requirement"
		case "face_mismatch":
			status, livenessStatus, providerCode, rejectionReason = "rejected", "failed", "FACE_MISMATCH", "Facial verification did not match"
		case "liveness_failed":
			status, livenessStatus, providerCode, rejectionReason = "rejected", "failed", "LIVENESS_FAILED", "Liveness verification did not pass"
		default:
			status, providerCode, rejectionReason = "requires_review", "MALFORMED_RESPONSE", "Ninja completed verification without a supported outcome"
		}
	case "failed", "cancelled", "expired":
		status, providerCode, rejectionReason = "rejected", "VERIFICATION_INCOMPLETE", "Ninja verification was not completed"
	}
	var confidence any
	if result.LivenessScore != nil {
		confidence = *result.LivenessScore
	}
	commandTag, err := s.database.Exec(r.Context(), `
		UPDATE kyc_records
		SET status = $1,
		    liveness_status = $2,
		    liveness_confidence = $3,
		    provider_code = $4,
		    rejection_reason = $5,
		    verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE NULL END,
		    updated_at = NOW()
		WHERE user_id = $6 AND provider = 'ninja' AND provider_reference = $7`,
		status, livenessStatus, confidence, providerCode, rejectionReason, uid, reference,
	)
	if err != nil {
		s.logger.Error("ninja_kyc_status_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store KYC verification status"})
		return
	}
	if commandTag.RowsAffected() == 0 {
		writeJSON(w, http.StatusConflict, map[string]string{"error": "Ninja verification changed while status was being refreshed"})
		return
	}
	if status == "verified" && s.splits != nil {
		_ = s.splits.EnqueueHeldSalaryCycles(r.Context(), uid)
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status": status, "livenessStatus": livenessStatus,
		"livenessConfidence": result.LivenessScore, "providerCode": providerCode,
		"providerCodeExplanation": kystore.ExplainProviderCode(providerCode),
		"rejectionReason":         rejectionReason,
	})
}
