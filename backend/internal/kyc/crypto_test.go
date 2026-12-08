package kyc

import (
	"strings"
	"testing"
)

func TestEncryptAndFingerprint(t *testing.T) {
	secrets, err := NewSecrets(strings.Repeat("ab", 32), strings.Repeat("cd", 32))
	if err != nil {
		t.Fatal(err)
	}
	encrypted, err := secrets.Encrypt("12345678901")
	if err != nil {
		t.Fatal(err)
	}
	if encrypted == "" || encrypted == "12345678901" || strings.Contains(encrypted, "12345678901") {
		t.Fatalf("Encrypt() did not securely protect plaintext: %q", encrypted)
	}
	fingerprint := secrets.Fingerprint("12345678901")
	if fingerprint == "" || fingerprint == "12345678901" {
		t.Fatal("Fingerprint() did not produce a keyed fingerprint")
	}
	if fingerprint != secrets.Fingerprint("12345678901") {
		t.Fatal("Fingerprint() is not deterministic")
	}
	if fingerprint == secrets.Fingerprint("12345678902") {
		t.Fatal("Fingerprint() collided for different identifiers")
	}
	if Mask("12345678901") != "*******8901" {
		t.Fatalf("Mask() = %q, want %q", Mask("12345678901"), "*******8901")
	}
}
