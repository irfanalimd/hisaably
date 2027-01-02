package capture

import (
	"encoding/json"
	"errors"
	"testing"
	"time"
)

func TestParseRawCaptureTextGPayINR(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := `
Paid to
Greenleaf Kirana Store
greenleaf.store@okaxis
₹485.50
Completed • 29 Dec 2026, 7:15 PM
UPI transaction ID
635812345678
From: State Bank of India XXXX4321
Google Pay
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: ocr, Caption: "groceries", Source: "iOS Shortcut"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := items[0]
	if got.Amount != 485.5 || got.Currency != "INR" || got.Direction != "debit" {
		t.Fatalf("unexpected amount/currency/direction: %+v", got)
	}
	if got.Merchant != "Greenleaf Kirana Store" {
		t.Fatalf("unexpected merchant: %q", got.Merchant)
	}
	if got.Date != "2026-12-29" {
		t.Fatalf("unexpected date: %q", got.Date)
	}
	if got.UpiRef != "635812345678" || got.Vpa != "greenleaf.store@okaxis" || got.AccountLast4 != "4321" {
		t.Fatalf("unexpected UPI metadata: %+v", got)
	}
	if got.Category != "groceries" {
		t.Fatalf("unexpected category: %q", got.Category)
	}
}

func TestParseRawCaptureTextPhonePeSplitRupeeAndCaptionReimb(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := `
Transaction Successful
02 Jan 2027 at 08:40 PM
Paid to
Spice Garden Bistro
₹
1,250.00
UTR: 998877665544
Debited from
HDFC Bank XX8765
Powered by YES Bank
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: ocr, Caption: "dinner, Alex owes me"},
	}, "INR", "PhonePe Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := items[0]
	if got.Amount != 1250 || got.Currency != "INR" || got.Source != "PhonePe" {
		t.Fatalf("unexpected parsed fields: %+v", got)
	}
	if got.Merchant != "Spice Garden Bistro" || got.Date != "2027-01-02" {
		t.Fatalf("unexpected merchant/date: %+v", got)
	}
	if got.UpiRef != "998877665544" || got.AccountLast4 != "8765" {
		t.Fatalf("unexpected ref/last4: %+v", got)
	}
	if got.Category != "dinner" || got.OwedBy != "Alex" || got.OwedAmount != 1250 {
		t.Fatalf("unexpected caption reimbursement: %+v", got)
	}
	if sum := formatSummary(got); sum != "₹1250.00 · Spice Garden Bistro (dinner) · Owed by Alex" {
		t.Fatalf("unexpected summary: %q", sum)
	}
}

func TestParseRawCaptureTextApplePayUSDAndPartialOwed(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := `
Done
Approved
Corner Coffee Roasters
$24.75
Apple Card ending in 5544
12/28/2026
Apple Pay
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{OcrText: ocr, Caption: "food, Sam owes 12.50"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := items[0]
	if got.Amount != 24.75 || got.Currency != "USD" || got.Source != "Apple Pay" {
		t.Fatalf("unexpected apple pay fields: %+v", got)
	}
	if got.Merchant != "Corner Coffee Roasters" || got.Date != "2026-12-28" || got.AccountLast4 != "5544" {
		t.Fatalf("unexpected merchant/date/card: %+v", got)
	}
	if got.Category != "food" || got.OwedBy != "Sam" || got.OwedAmount != 12.5 {
		t.Fatalf("unexpected partial owed: %+v", got)
	}
}

func TestParseRawCaptureTextCreditAndExplicitOverrides(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := `
Money Received
Received from Priya Patel
₹750
Today
UTR 112233445566
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: ocr, Merchant: "Priya Reimbursement", Category: "transfers"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := items[0]
	if got.Direction != "credit" || got.Amount != 750 || got.Date != "2027-01-02" {
		t.Fatalf("unexpected credit fields: %+v", got)
	}
	if got.Merchant != "Priya Reimbursement" || got.Category != "transfers" {
		t.Fatalf("expected explicit JSON overrides to win: %+v", got)
	}
	if got.UpiRef != "112233445566" {
		t.Fatalf("expected UTR to still populate from rawText: %+v", got)
	}
}

func TestParseRawCaptureTextRejectsNoAmountAndIgnoresUtrAsAmount(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocrOnlyIDs := `
Paid to Random Shop
UPI Transaction ID
635812345678
2026
`
	if _, err := NormalizeCaptureItems([]CaptureItemInput{{RawText: ocrOnlyIDs}}, "INR", "iOS Shortcut", now); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload when no amount present, got %v", err)
	}
	if _, err := NormalizeCaptureItems([]CaptureItemInput{{RawText: "   "}}, "INR", "iOS Shortcut", now); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload for blank rawText, got %v", err)
	}
}

func TestParseRawCaptureTextPreventsRsSubstringFalsePositive(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := "Corner Coffee Roasters 24\n$18.50\nApproved\nApple Pay\nYesterday"
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: ocr, Source: "iOS Shortcut"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := items[0]
	if got.Amount != 18.5 || got.Currency != "USD" || got.Source != "Apple Pay" {
		t.Fatalf("expected 18.50 USD Apple Pay (not INR from 'Roasters 24'), got %+v", got)
	}
	if got.Date != "2027-01-01" {
		t.Fatalf("expected Yesterday=2027-01-01, got %q", got.Date)
	}
}

func TestParseRawCaptureTextMultilineHeaderSkipsBoilerplateAndVpa(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := `
Paid to
Transaction Successful
Spice Garden Bistro
₹450.00
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{{RawText: ocr}}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if items[0].Merchant != "Spice Garden Bistro" {
		t.Fatalf("expected Spice Garden Bistro, got %q", items[0].Merchant)
	}

	ocrVpa := `
Paid to
shop@okaxis
Sunrise Bakery
₹210
`
	items, err = NormalizeCaptureItems([]CaptureItemInput{{RawText: ocrVpa}}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if items[0].Merchant != "Sunrise Bakery" || items[0].Vpa != "shop@okaxis" {
		t.Fatalf("expected Sunrise Bakery with shop@okaxis, got %+v", items[0])
	}
}

func TestParseRawCaptureTextPaytmLakhAndDateOrders(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	paytmOcr := `
Paid Successfully
Paytm
Metro Furniture Mart
₹1,25,000.50
UPI Ref No 445566778899
04/05/2026
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: paytmOcr, Source: "iOS Shortcut"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got := items[0]
	if got.Amount != 125000.5 || got.Currency != "INR" || got.Source != "Paytm" {
		t.Fatalf("unexpected Paytm lakh fields: %+v", got)
	}
	if got.Date != "2026-05-04" || got.UpiRef != "445566778899" {
		t.Fatalf("expected DMY date 2026-05-04 and ref, got %+v", got)
	}

	appleSplitOcr := `
Approved
Blue Bottle Cafe
$
14.25
04/05/2026
Apple Pay
`
	items, err = NormalizeCaptureItems([]CaptureItemInput{
		{RawText: appleSplitOcr, Source: "iOS Shortcut"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	got = items[0]
	if got.Amount != 14.25 || got.Currency != "USD" || got.Source != "Apple Pay" {
		t.Fatalf("unexpected split USD Apple Pay fields: %+v", got)
	}
	if got.Date != "2026-04-05" {
		t.Fatalf("expected MDY date 2026-04-05, got %+v", got)
	}
}

func TestParseRawCaptureTextCaptionEdgeCasesAndSourcePreservation(t *testing.T) {
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)

	// GPay source overrides generic "iOS Shortcut"
	gpayOcr := "Paid to\nFresh Mart\n₹300\nUPI transaction ID\n123456789012\nGoogle Pay"
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: gpayOcr, Caption: "groceries, reimbursable", Source: "iOS Shortcut"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if items[0].Source != "GPay" {
		t.Fatalf("expected source GPay to replace generic iOS Shortcut, got %q", items[0].Source)
	}
	if items[0].Category != "groceries" || items[0].OwedBy != "Someone" || items[0].OwedAmount != 300 {
		t.Fatalf("unexpected anonymous reimbursable caption: %+v", items[0])
	}

	// "Alex owes me for dinner"
	items, err = NormalizeCaptureItems([]CaptureItemInput{
		{RawText: gpayOcr, Caption: "Alex owes me for dinner"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if items[0].OwedBy != "Alex" || items[0].Category != "dinner" || items[0].OwedAmount != 300 {
		t.Fatalf("unexpected named for-category caption: %+v", items[0])
	}

	// Long note (>3 words) lands in Note, not Category
	longCaption := "picked up supplies for the office party"
	items, err = NormalizeCaptureItems([]CaptureItemInput{
		{RawText: gpayOcr, Caption: longCaption},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if items[0].Category != "" || items[0].Note != longCaption {
		t.Fatalf("expected long caption in Note, got category=%q note=%q", items[0].Category, items[0].Note)
	}

	// owedAmount > amount rejected
	if _, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: gpayOcr, Caption: "Alex owes 500"},
	}, "INR", "iOS Shortcut", now); !errors.Is(err, ErrInvalidPayload) {
		t.Fatalf("expected ErrInvalidPayload when owedAmount > amount, got %v", err)
	}

	// Mixed batch: structured JSON + rawText
	batch, err := NormalizeCaptureItems([]CaptureItemInput{
		{Amount: 19.99, Merchant: "Book Shop", Currency: "USD", Category: "shopping"},
		{RawText: gpayOcr, Caption: "groceries"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("unexpected mixed batch error: %v", err)
	}
	if len(batch) != 2 || batch[0].Merchant != "Book Shop" || batch[1].Source != "GPay" {
		t.Fatalf("unexpected mixed batch result: %+v", batch)
	}
}

func TestSnapshotPayloadSealUnsealRoundTrip(t *testing.T) {
	priv, spki := generateTestRSAKeypair(t, 2048)
	now := time.Date(2027, 1, 2, 10, 0, 0, 0, time.UTC)
	ocr := `
Paid to
Greenleaf Kirana Store
greenleaf.store@okaxis
₹485.50
Completed • 02 Jan 2027, 7:15 PM
UPI transaction ID
635812345678
From: State Bank of India XXXX4321
Google Pay
`
	items, err := NormalizeCaptureItems([]CaptureItemInput{
		{RawText: ocr, Caption: "dinner, Alex owes 240", Source: "iOS Shortcut"},
	}, "INR", "iOS Shortcut", now)
	if err != nil {
		t.Fatalf("normalize failed: %v", err)
	}
	raw, err := json.Marshal(items[0])
	if err != nil {
		t.Fatalf("marshal failed: %v", err)
	}

	userID := "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
	wrappedKey, iv, ct, err := SealPayload(spki, userID, raw)
	if err != nil {
		t.Fatalf("SealPayload failed: %v", err)
	}
	decrypted, err := unsealForTest(t, priv, userID, wrappedKey, iv, ct)
	if err != nil {
		t.Fatalf("unseal failed: %v", err)
	}

	var got normalizedCapturePayload
	if err := json.Unmarshal(decrypted, &got); err != nil {
		t.Fatalf("unmarshal decrypted failed: %v", err)
	}
	if got.Merchant != "Greenleaf Kirana Store" || got.Amount != 485.5 || got.Currency != "INR" ||
		got.UpiRef != "635812345678" || got.Vpa != "greenleaf.store@okaxis" || got.AccountLast4 != "4321" ||
		got.OwedBy != "Alex" || got.OwedAmount != 240 || got.Source != "GPay" || got.Category != "dinner" {
		t.Fatalf("round-trip mismatch: %+v", got)
	}
}

