package kyc

import "strings"

func ExplainProviderCode(code string) string {
	switch strings.ToUpper(strings.TrimSpace(code)) {
	case "VERIFIED":
		return "NIN and profile-name match passed verification."
	case "INVALID_ID", "NIN_NOT_FOUND":
		return "Submitted NIN could not be found in the registry."
	case "NIN_SUSPENDED":
		return "The registry reports this NIN as suspended."
	case "BVN_MISMATCH", "NIN_MISMATCH":
		return "The NIN did not match the name on the account profile."
	case "LIVENESS_FAILED":
		return "Selfie liveness match did not meet confidence threshold."
	case "FACE_MISMATCH":
		return "Selfie did not match the identity record."
	case "UNDERAGE":
		return "Identity does not meet the minimum age requirement."
	case "REVIEW", "TIMEOUT", "SERVICE_DOWN", "PENDING_MANUAL_REVIEW", "PENDING":
		return "Verification provider requires manual compliance review or retry."
	case "VERIFICATION_INCOMPLETE":
		return "Hosted verification was not completed."
	default:
		return "Submit required identity details to complete compliance verification."
	}
}

func ProviderForCountry(country string) string {
	if strings.EqualFold(strings.TrimSpace(country), "NG") {
		return "ninja"
	}
	return "manual_intl_review"
}
