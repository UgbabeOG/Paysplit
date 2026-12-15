package httpapi

import (
	"testing"
	"time"
)

func TestValidateDateOfBirth(t *testing.T) {
	now := time.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC)
	tomorrow := today.AddDate(0, 0, 1).Format("2006-01-02")

	cases := []struct {
		name    string
		value   string
		wantErr bool
	}{
		{name: "missing date of birth", value: "", wantErr: true},
		{name: "whitespace only", value: "   ", wantErr: true},
		{name: "wrong separator format", value: "14/12/2000", wantErr: true},
		{name: "missing zero padding", value: "2000-2-3", wantErr: true},
		{name: "invalid calendar date", value: "2000-02-30", wantErr: true},
		{name: "invalid month", value: "2000-13-01", wantErr: true},
		{name: "future date", value: tomorrow, wantErr: true},
		{name: "far future date", value: "2999-01-01", wantErr: true},
		{name: "today is valid", value: today.Format("2006-01-02"), wantErr: false},
		{name: "valid adult date", value: "1995-06-15", wantErr: false},
		{name: "valid with surrounding whitespace", value: "  1990-01-31  ", wantErr: false},
		{name: "leap day valid in leap year", value: "2000-02-29", wantErr: false},
		{name: "leap day invalid in non-leap year", value: "2001-02-29", wantErr: true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateDateOfBirth(tc.value)
			if tc.wantErr && err == nil {
				t.Fatalf("validateDateOfBirth(%q) = nil, want error", tc.value)
			}
			if !tc.wantErr && err != nil {
				t.Fatalf("validateDateOfBirth(%q) = %v, want nil", tc.value, err)
			}
		})
	}
}
