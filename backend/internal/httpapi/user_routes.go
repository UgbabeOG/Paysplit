package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	userstore "github.com/UgbabeOG/Paysplit/backend/internal/users"
)

type userIDContextKey struct{}

var countryCodePattern = regexp.MustCompile(`^[A-Za-z]{2}$`)

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.auth == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Authentication is not configured"})
			return
		}
		header := r.Header.Get("Authorization")
		if !strings.HasPrefix(header, "Bearer ") {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Authentication required"})
			return
		}
		token := strings.TrimSpace(strings.TrimPrefix(header, "Bearer "))
		if token == "" || strings.ContainsAny(token, " \t\r\n") {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid authentication token"})
			return
		}
		claims, err := s.auth.Verify(r.Context(), token)
		if err != nil {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "Invalid or expired authentication token"})
			return
		}
		var userID string
		err = s.database.QueryRow(r.Context(),
			`SELECT id::text FROM users WHERE auth_provider = 'clerk' AND auth_provider_id = $1`,
			claims.Subject,
		).Scan(&userID)
		if errors.Is(err, pgx.ErrNoRows) {
			if s.clerkDirectory == nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "User provisioning is not configured"})
				return
			}
			clerkUser, lookupErr := s.clerkDirectory.GetUser(r.Context(), claims.Subject)
			if lookupErr != nil {
				s.logger.Error("clerk_user_lookup_failed", "error", lookupErr)
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to initialize user profile"})
				return
			}
			if clerkUser.ID != claims.Subject {
				writeJSON(w, http.StatusBadGateway, map[string]string{"error": "Unable to initialize user profile"})
				return
			}
			userID, err = userstore.ProvisionClerkUser(r.Context(), s.database, clerkUser)
			if err != nil {
				if errors.Is(err, userstore.ErrAuthProviderCollision) {
					writeJSON(w, http.StatusConflict, map[string]string{"error": "The Clerk account conflicts with an existing user"})
					return
				}
				var databaseError *pgconn.PgError
				if errors.As(err, &databaseError) && databaseError.Code == "23505" {
					writeJSON(w, http.StatusConflict, map[string]string{"error": "The Clerk account conflicts with an existing user"})
					return
				}
				s.logger.Error("clerk_user_provision_failed", "error", err)
				writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to initialize user profile"})
				return
			}
			err = nil
		}
		if err != nil {
			s.logger.Error("authenticated_user_lookup_failed", "error", err)
			writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to authenticate user"})
			return
		}
		ctx := context.WithValue(r.Context(), userIDContextKey{}, userID)
		next.ServeHTTP(w, r.WithContext(ctx))
	}
}

func requestUserID(r *http.Request) string {
	userID, _ := r.Context().Value(userIDContextKey{}).(string)
	return userID
}

func decodeRequest(w http.ResponseWriter, r *http.Request, destination any) bool {
	r.Body = http.MaxBytesReader(w, r.Body, 16*1024)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(destination); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid JSON request"})
		return false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Request must contain one JSON object"})
		return false
	}
	return true
}

type profileResponse struct {
	ID                  string    `json:"id"`
	Email               string    `json:"email"`
	FirstName           string    `json:"firstName"`
	LastName            string    `json:"lastName"`
	Phone               string    `json:"phone"`
	Country             string    `json:"country"`
	EmailVerified       bool      `json:"emailVerified"`
	OnboardingCompleted bool      `json:"onboardingCompleted"`
	KYCStatus           string    `json:"kycStatus"`
	KYCRegion           string    `json:"kycRegion"`
	LivenessStatus      string    `json:"livenessStatus"`
	CreatedAt           time.Time `json:"createdAt"`
}

func (s *Server) getProfile(w http.ResponseWriter, r *http.Request) {
	var profile profileResponse
	err := s.database.QueryRow(r.Context(), `
		SELECT u.id, u.email, u.first_name, u.last_name, u.phone, u.country,
		       u.email_verified, u.onboarding_completed, u.created_at,
		       COALESCE(k.status, 'unverified'),
		       COALESCE(k.kyc_region, CASE WHEN u.country = 'NG' THEN 'NG' ELSE 'INTL' END),
		       COALESCE(k.liveness_status, 'not_started')
		FROM users u
		LEFT JOIN kyc_records k ON k.user_id = u.id
		WHERE u.id = $1`,
		requestUserID(r),
	).Scan(
		&profile.ID, &profile.Email, &profile.FirstName, &profile.LastName, &profile.Phone,
		&profile.Country, &profile.EmailVerified, &profile.OnboardingCompleted, &profile.CreatedAt,
		&profile.KYCStatus, &profile.KYCRegion, &profile.LivenessStatus,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("profile_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load profile"})
		return
	}
	writeJSON(w, http.StatusOK, profile)
}

type profileUpdateRequest struct {
	FirstName           *string `json:"firstName"`
	LastName            *string `json:"lastName"`
	Phone               *string `json:"phone"`
	Country             *string `json:"country"`
	OnboardingCompleted *bool   `json:"onboardingCompleted"`
}

func (s *Server) updateProfile(w http.ResponseWriter, r *http.Request) {
	var input profileUpdateRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.FirstName == nil && input.LastName == nil && input.Phone == nil && input.Country == nil && input.OnboardingCompleted == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "At least one profile field is required"})
		return
	}
	if input.FirstName != nil && (len(strings.TrimSpace(*input.FirstName)) == 0 || len(*input.FirstName) > 80) ||
		input.LastName != nil && (len(strings.TrimSpace(*input.LastName)) == 0 || len(*input.LastName) > 80) ||
		input.Phone != nil && len(*input.Phone) > 20 ||
		input.Country != nil && !countryCodePattern.MatchString(*input.Country) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid profile fields"})
		return
	}
	var profile profileResponse
	err := s.database.QueryRow(r.Context(), `
		UPDATE users
		SET first_name = COALESCE($1, first_name),
		    last_name = COALESCE($2, last_name),
		    phone = COALESCE($3, phone),
		    country = COALESCE($4, country),
		    onboarding_completed = COALESCE($5, onboarding_completed),
		    updated_at = NOW()
		WHERE id = $6
		RETURNING id, email, first_name, last_name, phone, country,
		          email_verified, onboarding_completed, created_at`,
		trimmed(input.FirstName), trimmed(input.LastName), trimmed(input.Phone), upper(input.Country),
		input.OnboardingCompleted, requestUserID(r),
	).Scan(
		&profile.ID, &profile.Email, &profile.FirstName, &profile.LastName, &profile.Phone,
		&profile.Country, &profile.EmailVerified, &profile.OnboardingCompleted, &profile.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("profile_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update profile"})
		return
	}
	writeJSON(w, http.StatusOK, profile)
}

type salaryProfileResponse struct {
	EmployerName       string `json:"employerName"`
	ExpectedSalaryKobo int64  `json:"expectedSalaryKobo"`
	PayDayOfMonth      int    `json:"payDayOfMonth"`
	AutoSplitEnabled   bool   `json:"autoSplitEnabled"`
	NextExpectedDate   string `json:"nextExpectedDate"`
}

func (s *Server) getSalaryProfile(w http.ResponseWriter, r *http.Request) {
	var profile salaryProfileResponse
	err := s.database.QueryRow(r.Context(), `
		SELECT COALESCE(sp.employer_name, ''),
		       COALESCE(sp.expected_salary_kobo, 0),
		       COALESCE(sp.pay_day_of_month, 25),
		       COALESCE(sp.auto_split_enabled, TRUE),
		       COALESCE(sp.next_expected_date::text, '')
		FROM users u
		LEFT JOIN salary_profiles sp ON sp.user_id = u.id
		WHERE u.id = $1`,
		requestUserID(r),
	).Scan(&profile.EmployerName, &profile.ExpectedSalaryKobo, &profile.PayDayOfMonth, &profile.AutoSplitEnabled, &profile.NextExpectedDate)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("salary_profile_read_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to load salary profile"})
		return
	}
	if profile.NextExpectedDate == "" {
		profile.NextExpectedDate = nextPayDate(profile.PayDayOfMonth)
	}
	writeJSON(w, http.StatusOK, profile)
}

type salaryProfileUpdateRequest struct {
	EmployerName       *string `json:"employerName"`
	ExpectedSalaryKobo *int64  `json:"expectedSalaryKobo"`
	PayDayOfMonth      *int    `json:"payDayOfMonth"`
	AutoSplitEnabled   *bool   `json:"autoSplitEnabled"`
}

func (s *Server) updateSalaryProfile(w http.ResponseWriter, r *http.Request) {
	var input salaryProfileUpdateRequest
	if !decodeRequest(w, r, &input) {
		return
	}
	if input.EmployerName == nil && input.ExpectedSalaryKobo == nil && input.PayDayOfMonth == nil && input.AutoSplitEnabled == nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "At least one salary profile field is required"})
		return
	}
	if input.EmployerName != nil && len(*input.EmployerName) > 120 ||
		input.ExpectedSalaryKobo != nil && (*input.ExpectedSalaryKobo < 0 || *input.ExpectedSalaryKobo > 1_000_000_000_000) ||
		input.PayDayOfMonth != nil && (*input.PayDayOfMonth < 1 || *input.PayDayOfMonth > 31) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid salary profile data"})
		return
	}

	tx, err := s.database.Begin(r.Context())
	if err != nil {
		s.logger.Error("salary_profile_update_begin_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	defer func() { _ = tx.Rollback(context.Background()) }()

	var userID string
	var current salaryProfileResponse
	err = tx.QueryRow(r.Context(), `
		SELECT u.id, COALESCE(sp.employer_name, ''), COALESCE(sp.expected_salary_kobo, 0),
		       COALESCE(sp.pay_day_of_month, 25), COALESCE(sp.auto_split_enabled, TRUE)
		FROM users u
		LEFT JOIN salary_profiles sp ON sp.user_id = u.id
		WHERE u.id = $1
		FOR UPDATE OF u`,
		requestUserID(r),
	).Scan(&userID, &current.EmployerName, &current.ExpectedSalaryKobo, &current.PayDayOfMonth, &current.AutoSplitEnabled)
	if errors.Is(err, pgx.ErrNoRows) {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "User profile is not available"})
		return
	}
	if err != nil {
		s.logger.Error("salary_profile_read_for_update_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	if input.EmployerName != nil {
		current.EmployerName = strings.TrimSpace(*input.EmployerName)
	}
	if input.ExpectedSalaryKobo != nil {
		current.ExpectedSalaryKobo = *input.ExpectedSalaryKobo
	}
	if input.PayDayOfMonth != nil {
		current.PayDayOfMonth = *input.PayDayOfMonth
	}
	if input.AutoSplitEnabled != nil {
		current.AutoSplitEnabled = *input.AutoSplitEnabled
	}
	current.NextExpectedDate = nextPayDate(current.PayDayOfMonth)
	_, err = tx.Exec(r.Context(), `
		INSERT INTO salary_profiles (user_id, employer_name, expected_salary_kobo, pay_day_of_month, auto_split_enabled, next_expected_date)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (user_id) DO UPDATE SET employer_name = EXCLUDED.employer_name,
		  expected_salary_kobo = EXCLUDED.expected_salary_kobo, pay_day_of_month = EXCLUDED.pay_day_of_month,
		  auto_split_enabled = EXCLUDED.auto_split_enabled, next_expected_date = EXCLUDED.next_expected_date,
		  updated_at = NOW()`,
		userID, current.EmployerName, current.ExpectedSalaryKobo, current.PayDayOfMonth, current.AutoSplitEnabled, current.NextExpectedDate,
	)
	if err != nil {
		s.logger.Error("salary_profile_write_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	if err := tx.Commit(r.Context()); err != nil {
		s.logger.Error("salary_profile_update_commit_failed", "error", err)
		writeJSON(w, http.StatusInternalServerError, map[string]string{"error": "Unable to update salary profile"})
		return
	}
	writeJSON(w, http.StatusOK, current)
}

func trimmed(value *string) *string {
	if value == nil {
		return nil
	}
	result := strings.TrimSpace(*value)
	return &result
}

func upper(value *string) *string {
	if value == nil {
		return nil
	}
	result := strings.ToUpper(*value)
	return &result
}

func nextPayDate(day int) string {
	now := time.Now().UTC()
	year, month := now.Year(), now.Month()
	if now.Day() >= day {
		month++
	}
	first := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
	lastDay := time.Date(first.Year(), first.Month()+1, 0, 0, 0, 0, 0, time.UTC).Day()
	if day > lastDay {
		day = lastDay
	}
	return time.Date(first.Year(), first.Month(), day, 0, 0, 0, 0, time.UTC).Format("2006-01-02")
}
