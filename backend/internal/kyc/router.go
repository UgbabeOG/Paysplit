package kyc

import "strings"

func ExplainProviderCode(code string) string {
	switch strings.ToUpper(strings.TrimSpace(code)) {
	case "VERIFIED":
		return "Identity records and liveness check passed verification."
	case "INVALID_ID":
		return "Submitted ID number could not be found in registry."
	case "BVN_MISMATCH", "NIN_MISMATCH":
		return "Submitted identity details did not match registry records."
	case "LIVENESS_FAILED":
		return "Selfie liveness match did not meet confidence threshold."
	case "TIMEOUT", "SERVICE_DOWN", "PENDING_MANUAL_REVIEW":
		return "Verification provider requires manual compliance review or retry."
	default:
		return "Submit required identity details to complete compliance verification."
	}
}

func ProviderForCountry(country string) string {
	if strings.EqualFold(strings.TrimSpace(country), "NG") {
		return "dojah"
	}
	return "manual_intl_review"
}
