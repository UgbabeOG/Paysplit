package kyc

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"io"
	"strings"
)

type Secrets struct {
	encryptionKey []byte
	hmacKey       []byte
}

func NewSecrets(encryptionRaw, hmacRaw string) (Secrets, error) {
	encryptionKey, err := decodeKey(encryptionRaw)
	if err != nil || len(encryptionKey) != 32 {
		return Secrets{}, errors.New("KYC encryption key must be 32 bytes")
	}
	hmacKey, err := decodeKey(hmacRaw)
	if err != nil || len(hmacKey) < 32 {
		return Secrets{}, errors.New("KYC HMAC key must be at least 32 bytes")
	}
	return Secrets{encryptionKey: encryptionKey, hmacKey: hmacKey}, nil
}

func (s Secrets) Encrypt(plaintext string) (string, error) {
	if plaintext == "" {
		return "", nil
	}
	block, err := aes.NewCipher(s.encryptionKey)
	if err != nil {
		return "", err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return "", err
	}
	sealed := gcm.Seal(nil, nonce, []byte(plaintext), nil)
	return base64.RawStdEncoding.EncodeToString(nonce) + "." +
		base64.RawStdEncoding.EncodeToString(sealed), nil
}

func (s Secrets) Fingerprint(value string) string {
	if value == "" {
		return ""
	}
	kdf := hmac.New(sha256.New, s.hmacKey)
	_, _ = kdf.Write([]byte("paysplit:kyc-fingerprint:v1"))
	derivedKey := kdf.Sum(nil)
	fingerprint := hmac.New(sha256.New, derivedKey)
	_, _ = fingerprint.Write([]byte(value))
	return hex.EncodeToString(fingerprint.Sum(nil))
}

func (s Secrets) Configured() bool {
	return len(s.encryptionKey) == 32 && len(s.hmacKey) >= 32
}

func Mask(value string) string {
	value = strings.ReplaceAll(strings.TrimSpace(value), " ", "")
	if value == "" {
		return ""
	}
	if len(value) <= 4 {
		return strings.Repeat("*", len(value))
	}
	return strings.Repeat("*", len(value)-4) + value[len(value)-4:]
}

func decodeKey(raw string) ([]byte, error) {
	raw = strings.TrimSpace(raw)
	if decoded, err := hex.DecodeString(raw); err == nil {
		return decoded, nil
	}
	if decoded, err := base64.StdEncoding.DecodeString(raw); err == nil {
		return decoded, nil
	}
	return base64.RawStdEncoding.DecodeString(raw)
}
