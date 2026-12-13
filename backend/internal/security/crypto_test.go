package security

import (
	"testing"
	"time"
)

func TestPasswordHashAndVerify(t *testing.T) {
	hash, err := HashPassword("SuperSecret123!")
	if err != nil {
		t.Fatalf("HashPassword() error = %v", err)
	}
	if !VerifyPassword("SuperSecret123!", hash) {
		t.Fatal("VerifyPassword() rejected valid password")
	}
	if VerifyPassword("WrongPassword!", hash) {
		t.Fatal("VerifyPassword() accepted invalid password")
	}
}

func TestJWTSignVerifyAndRejectExpiredOrTampered(t *testing.T) {
	secret := "0123456789abcdef0123456789abcdef"
	token, err := SignJWT(SessionClaims{
		Subject:      "user-123",
		Email:        "ada@example.test",
		Role:         "user",
		TokenVersion: 2,
	}, secret, time.Hour)
	if err != nil {
		t.Fatalf("SignJWT() error = %v", err)
	}

	claims, err := VerifyJWT(token, secret)
	if err != nil {
		t.Fatalf("VerifyJWT() error = %v", err)
	}
	if claims.Subject != "user-123" || claims.Role != "user" || claims.TokenVersion != 2 {
		t.Fatalf("unexpected claims = %+v", claims)
	}

	if _, err := VerifyJWT(token, "wrong-secret"); err == nil {
		t.Fatal("VerifyJWT() accepted wrong signing secret")
	}

	expired, _ := SignJWT(SessionClaims{
		Subject: "user-123",
		Role:    "admin",
		Exp:     time.Now().Add(-time.Minute).Unix(),
	}, secret, time.Hour)
	if _, err := VerifyJWT(expired, secret); err == nil {
		t.Fatal("VerifyJWT() accepted expired token")
	}
}

func TestMaskIdentityAndCurrencyFormat(t *testing.T) {
	if got := MaskIdentity("12345678901"); got != "*******8901" {
		t.Fatalf("MaskIdentity = %q", got)
	}
	if got := FormatNGNFromKobo(1525050); got != "NGN 15,250.50" {
		t.Fatalf("FormatNGNFromKobo = %q", got)
	}
}
