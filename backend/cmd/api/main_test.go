package main

import (
	"reflect"
	"testing"

	"github.com/UgbabeOG/Paysplit/backend/internal/config"
)

func TestNewNinjaClientRequiresBothCredentialsWithoutFailingStartup(t *testing.T) {
	tests := []struct {
		name        string
		apiKey      string
		flowID      string
		wantMissing []string
	}{
		{
			name:        "missing both",
			wantMissing: []string{"NINJA_API_KEY", "NINJA_FLOW_ID"},
		},
		{
			name:        "missing flow ID",
			apiKey:      "sandbox-secret",
			wantMissing: []string{"NINJA_FLOW_ID"},
		},
		{
			name:        "missing API key",
			flowID:      "vf_test1",
			wantMissing: []string{"NINJA_API_KEY"},
		},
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
			if client != nil {
				t.Fatal("newNinjaClient() returned a client without both credentials")
			}
			if !reflect.DeepEqual(missing, tt.wantMissing) {
				t.Fatalf("missing config = %v, want %v", missing, tt.wantMissing)
			}
		})
	}
}

func TestNewNinjaClientEnablesConfiguredFlow(t *testing.T) {
	client, missing, err := newNinjaClient(config.Config{
		NinjaAPIKey:  "sandbox-secret",
		NinjaFlowID:  "vf_test1",
		NinjaBaseURL: "https://api.sandbox.ninja.boucloud.io",
	})
	if err != nil {
		t.Fatalf("newNinjaClient() error = %v", err)
	}
	if !client.IsConfigured() {
		t.Fatal("configured Ninja client reports unconfigured")
	}
	if len(missing) != 0 {
		t.Fatalf("missing config = %v, want none", missing)
	}
}
