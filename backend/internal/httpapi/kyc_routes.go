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
	nigeriaIDPattern = regexp.MustCompile(`^\d{11}$`)
	datePattern      = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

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
	LivenessStatus          string     `json:"livenessStatus"`
	LivenessConfidence      *float64   `json:"livenessConfidence"`
	Provider                string     `json:"provider"`
	ProviderReference       string     `json:"providerReference"`
	RejectionReason         string     `json:"rejectionReason"`
	VerifiedAt              *time.Time `json:"verifiedAt"`
	UpdatedAt               time.Time  `json:"updatedAt"`
	DojahConfigured         bool       `json:"dojahConfigured"`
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
		       COALESCE(k.dob, ''),
		       COALESCE(k.liveness_status, 'not_started'),
		       k.liveness_confidence,
		       COALESCE(k.provider, 'dojah'),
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
		&status.DOB, &status.LivenessStatus, &livenessConfidence,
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
	status.DojahConfigured = s.dojah != nil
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
	if !s.kycSecretsOK {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Secure KYC storage is not configured"})
		return
	}
	input.KYCRegion = strings.ToUpper(strings.TrimSpace(input.KYCRegion))
	if input.KYCRegion == "" {
		input.KYCRegion = "NG"
	}
	input.SelfieBase64 = strings.TrimSpace(input.SelfieBase64)
	if len(input.SelfieBase64) < 50 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Live camera selfie capture is required"})
		return
	}
	if len(input.SelfieBase64) > 5<<20 {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Liveness selfie is too large"})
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
	if input.DOB == "" || !datePattern.MatchString(input.DOB) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Date of birth must use YYYY-MM-DD"})
		return
	}
	if _, err := time.Parse("2006-01-02", input.DOB); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid date of birth"})
		return
	}

	if input.KYCRegion == "INTL" {
		s.initiateInternationalKYC(w, r, input)
		return
	}
	if input.KYCRegion != "NG" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid KYC region"})
		return
	}
	s.initiateNigeriaKYC(w, r, input)
}

func (s *Server) initiateInternationalKYC(w http.ResponseWriter, r *http.Request, input kycInitiateRequest) {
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
			dob, liveness_status, provider, provider_code, rejection_reason
		)
		VALUES ($1, 'pending', 'INTL', $2, $3, $4, $5, 'submitted', 'manual_intl_review', 'PENDING_MANUAL_REVIEW', '')
		ON CONFLICT (user_id) DO UPDATE SET
			status = 'pending',
			kyc_region = 'INTL',
			document_type = EXCLUDED.document_type,
			document_masked = EXCLUDED.document_masked,
			document_encrypted = EXCLUDED.document_encrypted,
			dob = EXCLUDED.dob,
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
	input.NIN = strings.TrimSpace(input.NIN)
	input.BVN = strings.TrimSpace(input.BVN)
	input.NGIDType = strings.ToLower(strings.TrimSpace(input.NGIDType))
	if input.NGIDType == "" {
		switch {
		case input.NIN != "" && input.BVN != "":
			input.NGIDType = "both"
		case input.BVN != "":
			input.NGIDType = "bvn"
		case input.NIN != "":
			input.NGIDType = "nin"
		}
	}
	if input.NGIDType != "bvn" && input.NGIDType != "nin" && input.NGIDType != "both" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Provide either a 11-digit BVN, 11-digit NIN, or both"})
		return
	}
	if (input.NGIDType == "bvn" || input.NGIDType == "both") && !nigeriaIDPattern.MatchString(input.BVN) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "BVN must be exactly 11 digits"})
		return
	}
	if (input.NGIDType == "nin" || input.NGIDType == "both") && !nigeriaIDPattern.MatchString(input.NIN) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "NIN must be exactly 11 digits"})
		return
	}

	ninMasked, bvnMasked := "", ""
	ninEncrypted, bvnEncrypted := "", ""
	ninHash, bvnHash := "", ""
	var err error
	if input.NIN != "" {
		ninMasked = kystore.Mask(input.NIN)
		ninEncrypted, err = s.kycSecrets.Encrypt(input.NIN)
		if err != nil {
			s.logger.Error("nin_encrypt_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to securely store KYC details"})
			return
		}
		ninHash = s.kycSecrets.Fingerprint(input.NIN)
	}
	if input.BVN != "" {
		bvnMasked = kystore.Mask(input.BVN)
		bvnEncrypted, err = s.kycSecrets.Encrypt(input.BVN)
		if err != nil {
			s.logger.Error("bvn_encrypt_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to securely store KYC details"})
			return
		}
		bvnHash = s.kycSecrets.Fingerprint(input.BVN)
	}

	uid := requestUserID(r)
	initialStatus := "pending"
	if s.dojah != nil {
		initialStatus = "in_progress"
	}
	_, err = s.database.Exec(r.Context(), `
		INSERT INTO kyc_records (
			user_id, status, kyc_region, ng_id_type, nin_masked, nin_encrypted, nin_hash,
			bvn_masked, bvn_encrypted, bvn_hash, dob, liveness_status, provider,
			provider_code, rejection_reason
		)
		VALUES ($1, $2, 'NG', $3, $4, $5, $6, $7, $8, $9, $10, 'submitted', 'dojah', '', '')
		ON CONFLICT (user_id) DO UPDATE SET
			status = EXCLUDED.status,
			kyc_region = 'NG',
			ng_id_type = EXCLUDED.ng_id_type,
			nin_masked = EXCLUDED.nin_masked,
			nin_encrypted = EXCLUDED.nin_encrypted,
			nin_hash = EXCLUDED.nin_hash,
			bvn_masked = EXCLUDED.bvn_masked,
			bvn_encrypted = EXCLUDED.bvn_encrypted,
			bvn_hash = EXCLUDED.bvn_hash,
			dob = EXCLUDED.dob,
			liveness_status = 'submitted',
			provider = 'dojah',
			provider_code = '',
			rejection_reason = '',
			verified_at = NULL,
			updated_at = NOW()`,
		uid, initialStatus, input.NGIDType, ninMasked, ninEncrypted, ninHash,
		bvnMasked, bvnEncrypted, bvnHash, input.DOB,
	)
	if err != nil {
		s.logger.Error("kyc_nigeria_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store KYC submission"})
		return
	}
	if s.dojah == nil {
		writeJSON(w, http.StatusAccepted, map[string]any{
			"status": "pending", "kycRegion": "NG", "ngIdType": input.NGIDType,
			"ninMasked": ninMasked, "bvnMasked": bvnMasked, "livenessStatus": "submitted",
			"dojahConfigured": false,
			"message":         "KYC details were stored as pending. Configure Dojah sandbox credentials or complete admin review before disbursement.",
		})
		return
	}

	userEmail, firstName, lastName := "", "", ""
	if err := s.database.QueryRow(r.Context(), `SELECT email, first_name, last_name FROM users WHERE id = $1`, uid).
		Scan(&userEmail, &firstName, &lastName); err != nil {
		s.logger.Error("kyc_user_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to complete KYC submission"})
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	status, livenessStatus, confidence, providerReference, providerCode, rejectionReason := "", "", (*float64)(nil), "", "", ""
	switch input.NGIDType {
	case "nin":
		result, providerErr := s.dojah.VerifyNinWithSelfie(ctx, input.NIN, input.SelfieBase64, 85)
		if providerErr != nil {
			status, providerCode, rejectionReason = "requires_review", "TIMEOUT", "Dojah verification could not be confirmed"
			livenessStatus = "submitted"
		} else {
			confidenceValue := result.Confidence
			confidence = &confidenceValue
			providerReference = result.ReferenceID
			providerCode = result.ProviderCode
			if result.Matched {
				status, livenessStatus, rejectionReason = "verified", "passed", ""
			} else if result.Confidence >= 65 {
				status, livenessStatus, rejectionReason = "requires_review", "failed", "NIN selfie liveness requires additional review"
			} else {
				status, livenessStatus, rejectionReason = "rejected", "failed", "NIN selfie liveness verification failed"
			}
		}
	case "bvn":
		result, providerErr := s.dojah.VerifyBVNWithSelfie(ctx, input.BVN, input.SelfieBase64, 85)
		if providerErr != nil {
			status, providerCode, rejectionReason = "requires_review", "TIMEOUT", "Dojah verification could not be confirmed"
			livenessStatus = "submitted"
		} else {
			confidenceValue := result.Confidence
			confidence = &confidenceValue
			providerReference = result.ReferenceID
			providerCode = result.ProviderCode
			if result.Matched {
				status, livenessStatus, rejectionReason = "verified", "passed", ""
			} else if result.Confidence >= 65 {
				status, livenessStatus, rejectionReason = "requires_review", "failed", "BVN selfie liveness requires additional review"
			} else {
				status, livenessStatus, rejectionReason = "rejected", "failed", "BVN identity or liveness verification failed"
			}
		}
	case "both":
		bvnResult, bvnErr := s.dojah.VerifyBVN(ctx, input.BVN, firstName, lastName, input.DOB)
		ninResult, ninErr := s.dojah.VerifyNinWithSelfie(ctx, input.NIN, input.SelfieBase64, 85)
		if bvnErr != nil || ninErr != nil {
			status, providerCode, rejectionReason = "requires_review", "TIMEOUT", "Dojah verification could not be confirmed"
			livenessStatus = "submitted"
		} else {
			confidenceValue := ninResult.Confidence
			confidence = &confidenceValue
			providerReference = ninResult.ReferenceID
			providerCode = "VERIFIED"
			if bvnResult.Matched && ninResult.Matched {
				status, livenessStatus, rejectionReason = "verified", "passed", ""
			} else {
				status = "requires_review"
				livenessStatus = "failed"
				rejectionReason = "BVN or NIN/selfie evidence requires additional review"
				if !bvnResult.Matched {
					providerCode = bvnResult.ProviderCode
				} else {
					providerCode = ninResult.ProviderCode
				}
			}
		}
	}

	_, err = s.database.Exec(r.Context(), `
		UPDATE kyc_records
		SET status = $1,
		    liveness_status = $2,
		    liveness_confidence = $3,
		    provider_reference = $4,
		    provider_code = $5,
		    rejection_reason = $6,
		    verified_at = CASE WHEN $1 = 'verified' THEN NOW() ELSE NULL END,
		    updated_at = NOW()
		WHERE user_id = $7`,
		status, livenessStatus, confidence, providerReference, providerCode, rejectionReason, uid,
	)
	if err != nil {
		s.logger.Error("kyc_provider_status_store_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to store KYC provider result"})
		return
	}

	if status == "verified" && s.splits != nil {
		_ = s.splits.EnqueueHeldSalaryCycles(r.Context(), uid)
	}
	if s.notifier != nil && userEmail != "" {
		cat := "kyc_submitted"
		title := "KYC Verification Submitted"
		msg := rejectionReason
		if status == "verified" {
			cat = "kyc_verified"
			title = "Identity Verified"
			msg = "Your identity and liveness verification passed. Your PaySplit salary collection and split features are unlocked."
		} else if status == "rejected" {
			cat = "kyc_rejected"
			title = "Identity Verification Rejected"
		}
		_ = s.notifier.NotifyUser(r.Context(), notifications.NotifyInput{
			UserID:   uid,
			Email:    userEmail,
			Category: cat,
			Title:    title,
			Message:  msg,
		})
	}

	httpStatus := http.StatusOK
	if status == "requires_review" {
		httpStatus = http.StatusAccepted
	}
	writeJSON(w, httpStatus, map[string]any{
		"status": status, "kycRegion": "NG", "ngIdType": input.NGIDType,
		"ninMasked": ninMasked, "bvnMasked": bvnMasked, "livenessStatus": livenessStatus,
		"livenessConfidence": confidence, "providerCode": providerCode,
		"providerCodeExplanation": kystore.ExplainProviderCode(providerCode),
		"rejectionReason":         rejectionReason,
	})
}

func (s *Server) callbackKYC(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusNotImplemented, map[string]string{
		"error": "Dojah verification status lookup is not enabled until a supported documented status endpoint is confirmed",
	})
}
