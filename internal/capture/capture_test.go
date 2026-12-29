package capture

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func generateTestRSAKeypair(t *testing.T, bits int) (*rsa.PrivateKey, string) {
	t.Helper()
	priv, err := rsa.GenerateKey(rand.Reader, bits)
	if err != nil {
		t.Fatalf("generate RSA key (%d bits): %v", bits, err)
	}
	spki, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatalf("marshal SPKI: %v", err)
	}
	return priv, base64.StdEncoding.EncodeToString(spki)
}

func unsealForTest(t *testing.T, priv *rsa.PrivateKey, aad, wrappedKeyB64, ivB64, ciphertextB64 string) ([]byte, error) {
	t.Helper()
	wrappedKey, err := base64.StdEncoding.DecodeString(wrappedKeyB64)
	if err != nil {
		return nil, err
	}
	iv, err := base64.StdEncoding.DecodeString(ivB64)
	if err != nil {
		return nil, err
	}
	ciphertext, err := base64.StdEncoding.DecodeString(ciphertextB64)
	if err != nil {
		return nil, err
	}

	ephemeralKey, err := rsa.DecryptOAEP(sha256.New(), rand.Reader, priv, wrappedKey, nil)
	if err != nil {
		return nil, err
	}
	block, err := aes.NewCipher(ephemeralKey)
	if err != nil {
		return nil, err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	var aadBytes []byte
	if aad != "" {
		aadBytes = []byte(aad)
	}
	return gcm.Open(nil, iv, ciphertext, aadBytes)
}

func TestValidatePublicKeySPKI(t *testing.T) {
	_, validSPKI := generateTestRSAKeypair(t, 2048)
	if _, err := ValidatePublicKeySPKI(validSPKI); err != nil {
		t.Fatalf("expected valid 2048-bit RSA SPKI, got error: %v", err)
	}

	if _, err := ValidatePublicKeySPKI(""); err == nil {
		t.Fatal("expected empty key to fail")
	}
	if _, err := ValidatePublicKeySPKI("not-base64!!!"); err == nil {
		t.Fatal("expected invalid base64 to fail")
	}
	if _, err := ValidatePublicKeySPKI(base64.StdEncoding.EncodeToString([]byte("garbage"))); err == nil {
		t.Fatal("expected invalid DER to fail")
	}

	_, shortSPKI := generateTestRSAKeypair(t, 1024)
	if _, err := ValidatePublicKeySPKI(shortSPKI); err == nil {
		t.Fatal("expected 1024-bit RSA key to be rejected")
	}

	ecPriv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("generate EC key: %v", err)
	}
	ecDER, err := x509.MarshalPKIXPublicKey(&ecPriv.PublicKey)
	if err != nil {
		t.Fatalf("marshal EC SPKI: %v", err)
	}
	if _, err := ValidatePublicKeySPKI(base64.StdEncoding.EncodeToString(ecDER)); err == nil {
		t.Fatal("expected non-RSA public key to be rejected")
	}
}

func TestSealPayloadRoundTripAndTamperRejection(t *testing.T) {
	priv, spki := generateTestRSAKeypair(t, 2048)
	otherPriv, _ := generateTestRSAKeypair(t, 2048)

	payload := map[string]any{
		"schema":   "hisaably-capture-v1",
		"merchant": "Corner Kirana Store",
		"amount":   245.5,
		"currency": "INR",
		"upiRef":   "123456789012",
	}
	plain, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}

	userID := "11111111-2222-3333-4444-555555555555"
	wrappedKey, iv, ct, err := SealPayload(spki, userID, plain)
	if err != nil {
		t.Fatalf("SealPayload failed: %v", err)
	}

	decrypted, err := unsealForTest(t, priv, userID, wrappedKey, iv, ct)
	if err != nil {
		t.Fatalf("unseal failed: %v", err)
	}
	if string(decrypted) != string(plain) {
		t.Fatalf("plaintext mismatch: got %s want %s", string(decrypted), string(plain))
	}

	if _, err := unsealForTest(t, otherPriv, userID, wrappedKey, iv, ct); err == nil {
		t.Fatal("expected decryption with wrong private key to fail")
	}

	if _, err := unsealForTest(t, priv, "99999999-2222-3333-4444-555555555555", wrappedKey, iv, ct); err == nil {
		t.Fatal("expected decryption with wrong AAD userID to fail")
	}
}

func TestNormalizeCaptureItems(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 30, 0, 0, time.UTC)

	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{
			Amount:       180.456,
			Merchant:     "  Demo Pharmacy  ",
			Category:     "medical",
			Utr:          "UTR 1234-5678-9012",
			AccountLast4: "Acct ****4321",
			Vpa:          " DemoShop@OKBIZAX ",
		},
		{
			Amount:    50,
			Merchant:  "Sample Chai Stall",
			Date:      "2026-12-27",
			Currency:  "INR",
			Direction: "expense",
			Ref:       "987654321098",
			Source:    "Meta Muse",
			Note:      "evening snacks",
		},
	}, "INR", "Shortcut Bot", now)
	if err != nil {
		t.Fatalf("NormalizeCaptureItems failed: %v", err)
	}
	if len(items) != 2 {
		t.Fatalf("expected 2 items, got %d", len(items))
	}

	first := items[0]
	if first.Amount != 180.46 || first.Merchant != "Demo Pharmacy" || first.Date != "2026-12-28" {
		t.Fatalf("unexpected first item core fields: %+v", first)
	}
	if first.Currency != "INR" || first.Direction != "debit" || first.Source != "Shortcut Bot" {
		t.Fatalf("unexpected first item defaults: %+v", first)
	}
	if first.UpiRef != "123456789012" || first.AccountLast4 != "4321" || first.Vpa != "demoshop@okbizax" {
		t.Fatalf("unexpected first item UPI metadata: %+v", first)
	}

	second := items[1]
	if second.UpiRef != "987654321098" || second.Source != "Meta Muse" || second.Date != "2026-12-27" {
		t.Fatalf("unexpected second item: %+v", second)
	}

	// Non-12-digit UTR should be ignored cleanly
	shortRef, err := NormalizeCaptureItems([]CaptureItemInput{
		{Amount: 25, Merchant: "Auto Fare", UpiRef: "12345"},
	}, "INR", "API", now)
	if err != nil {
		t.Fatalf("unexpected error for short ref: %v", err)
	}
	if shortRef[0].UpiRef != "" {
		t.Fatalf("expected short ref to be dropped, got %q", shortRef[0].UpiRef)
	}

	// Rejection cases
	badCases := []struct {
		name  string
		items []CaptureItemInput
	}{
		{"empty list", nil},
		{"zero amount", []CaptureItemInput{{Amount: 0, Merchant: "Shop"}}},
		{"negative amount", []CaptureItemInput{{Amount: -10, Merchant: "Shop"}}},
		{"empty merchant", []CaptureItemInput{{Amount: 100, Merchant: "   "}}},
		{"invalid date", []CaptureItemInput{{Amount: 100, Merchant: "Shop", Date: "28-12-2026"}}},
		{"invalid currency", []CaptureItemInput{{Amount: 100, Merchant: "Shop", Currency: "EUR"}}},
		{"invalid direction", []CaptureItemInput{{Amount: 100, Merchant: "Shop", Direction: "sideways"}}},
		{"too many items", make([]CaptureItemInput, MaxItemsPerCapture+1)},
	}
	for _, tc := range badCases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := NormalizeCaptureItems(tc.items, "INR", "API", now)
			if !errors.Is(err, ErrInvalidPayload) {
				t.Fatalf("expected ErrInvalidPayload for %s, got %v", tc.name, err)
			}
		})
	}
}

func TestNormalizeCaptureItemsReimbursement(t *testing.T) {
	now := time.Date(2026, 12, 28, 10, 30, 0, 0, time.UTC)

	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{Amount: 600, Merchant: "Corner Bistro", OwedBy: "Alex"},
		{Amount: 1200, Merchant: "City Diner", OwedBy: " Sam ", OwedAmount: 800.456},
		{Amount: 450, Merchant: "Stationery Shop", Reimbursable: true},
		{Amount: 500, Merchant: "Friend Payback", Direction: "credit", OwedBy: "Alex", OwedAmount: 500},
	}, "INR", "Meta Muse", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}

	if items[0].OwedAmount != 600 || items[0].OwedBy != "Alex" {
		t.Fatalf("expected owedBy without owedAmount to default to full amount, got %+v", items[0])
	}
	if items[1].OwedAmount != 800.46 || items[1].OwedBy != "Sam" {
		t.Fatalf("expected rounded partial owedAmount, got %+v", items[1])
	}
	if items[2].OwedAmount != 450 || items[2].OwedBy != "Someone" {
		t.Fatalf("expected reimbursable=true to default to Someone & full amount, got %+v", items[2])
	}
	if items[3].OwedAmount != 0 || items[3].OwedBy != "" {
		t.Fatalf("expected credit item to ignore owed fields, got %+v", items[3])
	}

	roundedItems, err := NormalizeCaptureItems([]CaptureItemInput{
		{Amount: 100, Merchant: "Rounding Test Cafe", OwedBy: "Alex", OwedAmount: 100.004},
	}, "INR", "Meta Muse", now)
	if err != nil {
		t.Fatalf("expected rounded equal owedAmount to succeed, got %v", err)
	}
	if roundedItems[0].OwedAmount != 100 || roundedItems[0].Amount != 100 {
		t.Fatalf("expected rounded equal amount/owedAmount of 100, got %+v", roundedItems[0])
	}

	badReimb := []struct {
		name string
		item CaptureItemInput
	}{
		{"negative owedAmount", CaptureItemInput{Amount: 500, Merchant: "Shop", OwedAmount: -10}},
		{"owedAmount exceeds amount", CaptureItemInput{Amount: 500, Merchant: "Shop", OwedAmount: 600}},
	}
	for _, tc := range badReimb {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := NormalizeCaptureItems([]CaptureItemInput{tc.item}, "INR", "API", now); !errors.Is(err, ErrInvalidPayload) {
				t.Fatalf("expected ErrInvalidPayload for %s, got %v", tc.name, err)
			}
		})
	}
}
