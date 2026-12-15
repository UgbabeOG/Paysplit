package httpapi

import "testing"

func TestValidatePhoneNumber(t *testing.T) {
	cases := []struct {
		name  string
		phone string
		valid bool
	}{
		{name: "empty", phone: "", valid: false},
		{name: "whitespace only", phone: "   ", valid: false},
		{name: "too short", phone: "123", valid: false},
		{name: "nigerian international valid", phone: "+2348012345678", valid: true},
		{name: "nigerian international with separators", phone: "+234 801 234 5678", valid: true},
		{name: "nigerian trunk variant valid", phone: "+23408012345678", valid: true},
		{name: "nigerian too few digits after country code", phone: "+234801234567", valid: false},
		{name: "nigerian too many digits after country code", phone: "+23480123456789", valid: false},
		{name: "uk international valid", phone: "+447700900123", valid: true},
		{name: "local nigerian format valid", phone: "08012345678", valid: true},
		{name: "separators stripped", phone: "801-234-5678", valid: true},
		{name: "letters rejected", phone: "abcdefghijk", valid: false},
		{name: "embedded letters rejected", phone: "+23480123abcd", valid: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := validatePhoneNumber(tc.phone); got != tc.valid {
				t.Fatalf("validatePhoneNumber(%q) = %v, want %v", tc.phone, got, tc.valid)
			}
		})
	}
}
