package capture

import (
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
