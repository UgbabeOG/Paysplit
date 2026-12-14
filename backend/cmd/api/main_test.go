package main

import (
	"reflect"
	"testing"

	"github.com/UgbabeOG/Paysplit/backend/internal/config"
)

func TestNewNinjaClientRequiresOnlyAPIKey(t *testing.T) {
	tests := []struct {
		name       string
		apiKey     string
		flowID     string
		configured bool
	}{
		{name: "missing API key"},
		{name: "identity only", apiKey: "sandbox-secret", configured: true},
		{name: "optional hosted flow", apiKey: "sandbox-secret", flowID: "vf_test1", configured: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			client, missing, err := newNinjaClient(config.Config{
				NinjaAPIKey:  tt.apiKey,
				NinjaFlowID:  tt.flowID,
				NinjaBaseURL: "https://api.sandbox.ninja.boucloud.io",
			})
			if err != nil {
				t.Fatalf("newNinjaClient() error = %v", err)
			}
			if (client != nil) != tt.configured {
				t.Fatalf("newNinjaClient() configured = %t, want %t", client != nil, tt.configured)
			}
			wantMissing := []string(nil)
			if !tt.configured {
				wantMissing = []string{"NINJA_API_KEY"}
			}
			if !reflect.DeepEqual(missing, wantMissing) {
				t.Fatalf("missing config = %v, want %v", missing, wantMissing)
			}
		})
	}
}
