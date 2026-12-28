package capture

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
)

const (
	minRSAKeyBits = 2048
	maxRSAKeyBits = 4096
)

// ValidatePublicKeySPKI decodes a base64-encoded SubjectPublicKeyInfo DER RSA public key
// and enforces safe RSA modulus sizes (2048–4096 bits).
func ValidatePublicKeySPKI(spkiB64 string) (*rsa.PublicKey, error) {
	cleaned := strings.TrimSpace(spkiB64)
	if cleaned == "" {
		return nil, errors.New("public key is required")
	}
	der, err := base64.StdEncoding.DecodeString(cleaned)
	if err != nil {
		return nil, fmt.Errorf("invalid base64 public key: %w", err)
	}
	parsed, err := x509.ParsePKIXPublicKey(der)
	if err != nil {
		return nil, fmt.Errorf("invalid SPKI public key: %w", err)
	}
	rsaPub, ok := parsed.(*rsa.PublicKey)
	if !ok {
		return nil, errors.New("public key must be RSA-OAEP compatible")
	}
	bits := rsaPub.N.BitLen()
	if bits < minRSAKeyBits || bits > maxRSAKeyBits {
		return nil, fmt.Errorf("RSA key size %d bits out of supported range (%d-%d)", bits, minRSAKeyBits, maxRSAKeyBits)
	}
	return rsaPub, nil
}

// SealPayload performs hybrid RSA-OAEP-SHA256 + AES-256-GCM encryption.
// The provided aad (typically the owner's userID) is bound to the AES-GCM tag so
// ciphertext cannot be replayed across accounts.
func SealPayload(spkiB64, aad string, plaintext []byte) (wrappedKeyB64, ivB64, ciphertextB64 string, err error) {
	pub, err := ValidatePublicKeySPKI(spkiB64)
	if err != nil {
		return "", "", "", err
	}

	ephemeralKey := make([]byte, 32)
	if _, err := rand.Read(ephemeralKey); err != nil {
		return "", "", "", fmt.Errorf("generate ephemeral key: %w", err)
	}
	iv := make([]byte, 12)
	if _, err := rand.Read(iv); err != nil {
		return "", "", "", fmt.Errorf("generate nonce: %w", err)
	}

	block, err := aes.NewCipher(ephemeralKey)
	if err != nil {
		return "", "", "", fmt.Errorf("create aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return "", "", "", fmt.Errorf("create gcm: %w", err)
	}

	var aadBytes []byte
	if aad != "" {
		aadBytes = []byte(aad)
	}
	ciphertext := gcm.Seal(nil, iv, plaintext, aadBytes)

	wrappedKey, err := rsa.EncryptOAEP(sha256.New(), rand.Reader, pub, ephemeralKey, nil)
	if err != nil {
		return "", "", "", fmt.Errorf("wrap ephemeral key: %w", err)
	}

	// Best-effort clear ephemeral AES key slice
	for i := range ephemeralKey {
		ephemeralKey[i] = 0
	}

	return base64.StdEncoding.EncodeToString(wrappedKey),
		base64.StdEncoding.EncodeToString(iv),
		base64.StdEncoding.EncodeToString(ciphertext),
		nil
}
