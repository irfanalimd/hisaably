package capture

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"time"
)

var (
	reExplicitINR = regexp.MustCompile(`(?i)(?:₹|\brs\.?|\binr)\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)`)
	reExplicitUSD = regexp.MustCompile(`(?i)(?:\$|\busd)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)`)
	reHasINR      = regexp.MustCompile(`(?i)(?:₹|\binr\b|\brs\.?(?:\s*\d|\s|$))`)
	reHasUSD      = regexp.MustCompile(`(?i)(?:\$|\busd\b)`)
	reBareCurLine = regexp.MustCompile(`(?i)^(₹|rs\.?|inr|\$|usd)$`)
	reStandaloneNum = regexp.MustCompile(`^([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)$`)
	reDigitsOnly    = regexp.MustCompile(`^\d+$`)

	reCreditSignal = regexp.MustCompile(`(?i)\b(received from|credited|refunded|cashback received|money received|paid you)\b`)

	reUpiRefLabeled = regexp.MustCompile(`(?i)(?:upi\s*(?:reference|ref|transaction)\s*(?:number|no\.?|id)?|utr|rrn)\s*[:\-#]?\s*\n?\s*(\d{12})\b`)
	reVpaAny        = regexp.MustCompile(`(?i)([a-z0-9._*•·-]+@[a-z]{2,20})`)
	reVpaUpiDomain  = regexp.MustCompile(`(?i)([a-z0-9._*•·-]+@(?:okaxis|okhdfcbank|okicici|oksbi|ybl|ibl|axl|paytm|upi|apl|icici|sbi|hdfcbank|axisbank|kotak|fbl|federal|indus|pnb|bob|cnrb|idfc|idfcbank|barodampay|freecharge|airtel|jio|waicici|waaxis|wahdfcbank|wasbi))\b`)

	reAcctBank = regexp.MustCompile(`(?i)(?:state bank of india|sbi|icici\s*bank|hdfc\s*bank|axis\s*bank|kotak(?:\s*mahindra)?\s*bank|punjab national bank|bank of baroda|canara bank|yes bank|indusind bank|union bank|idfc\s*first(?:\s*bank)?|federal bank)\s+(?:[a-z]+\s+)?(?:account\s*|a\/c\s*)?(?:ending\s*(?:in)?\s*)?(?:[x*•·.]{2,}\s*)?(\d{4})\b`)
	reAcctAc   = regexp.MustCompile(`(?i)\ba\/c\s*(?:no\.?\s*)?(?:[x*•·.]{2,}\s*)?(\d{4})\b`)
	reAcctFrom = regexp.MustCompile(`(?i)\b(?:debited from|paid from)\s+.*?(?:[x*•·.]{2,}\s*)?(\d{4})\b`)
	reAcctEnd  = regexp.MustCompile(`(?i)\bending\s+(?:in\s+)?(?:[x*•·.]{2,}\s*)?(\d{4})\b`)

	reDateDayMonYear = regexp.MustCompile(`(?i)\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?,?\s+(\d{4})\b`)
	reDateMonDayYear = regexp.MustCompile(`(?i)\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b`)
	reDateDayMon     = regexp.MustCompile(`(?i)\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\b`)
	reDateMonDay     = regexp.MustCompile(`(?i)\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})\b`)
	reDateISO        = regexp.MustCompile(`\b(\d{4}-\d{2}-\d{2})\b`)
	reDateSlash      = regexp.MustCompile(`\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b`)

	reMerchantExplicit = []*regexp.Regexp{
		regexp.MustCompile(`(?i)(?:paid to|sent to|payment to|transfer to|received from|paid successfully to|to:)[ \t]+([A-Za-z0-9 &'.\-_]{2,60})`),
		regexp.MustCompile(`(?im)^to[ \t]+([A-Za-z][A-Za-z0-9 &'.\-]{2,48})$`),
	}
	reMerchantHeaderOnly = regexp.MustCompile(`(?i)^(paid to|to|sent to|received from|paid successfully to|merchant)\s*:?$`)
	reBoilerplateLine    = regexp.MustCompile(`(?i)^(done|approved|completed|transaction successful|paid successfully|payment successful|received successfully|apple pay|google pay|gpay|phonepe|paytm|bhim|upi|receipt|status|details|share|repeat|split|need help|yesterday|today|powered by.*|\d{1,2}:\d{2}\s*(?:am|pm)?|[₹$€£\d,.\s]+)$`)
	reMerchantNoiseTail  = regexp.MustCompile(`(?i)\b(upi|completed|successful|verified|paid|sent)\b`)
	reCardLine           = regexp.MustCompile(`(?i)(?:card|visa|mastercard|amex|ending in|\*{4})`)
	reNonMerchantStart   = regexp.MustCompile(`(?i)^(upi|utr|rrn|ref|txn|debited|credited|from|bank|powered|account|a\/c|paid\s+on|date|time|on\s+\d)`)
	reOnlyAmountSymbols  = regexp.MustCompile(`^[₹$\d,.\s]+$`)

	reCaptionOwedNamed = regexp.MustCompile(`(?i)\b([A-Za-z][A-Za-z0-9 .'\-]{0,30}?)\s+owes(?:\s+me)?(?:\s+(?:₹|rs\.?|inr|\$|usd)?\s*([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?))?(?:\s+for\s+(.+))?$`)
	reCaptionOwedAnon  = regexp.MustCompile(`(?i)\b(?:owes\s+me|reimbursable)(?:\s+(?:₹|rs\.?|inr|\$|usd)?\s*([0-9]+(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?))?(?:\s+for\s+(.+))?$`)
	reTrimPunct        = regexp.MustCompile(`^[,;:\-\s]+|[,;:\-\s]+$`)
)

var monthMap = map[string]time.Month{
	"jan":  time.January,
	"feb":  time.February,
	"mar":  time.March,
	"apr":  time.April,
	"may":  time.May,
	"jun":  time.June,
	"jul":  time.July,
	"aug":  time.August,
	"sep":  time.September,
	"sept": time.September,
	"oct":  time.October,
	"nov":  time.November,
	"dec":  time.December,
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

func parseMoneyNumber(raw string) float64 {
	clean := strings.ReplaceAll(strings.TrimSpace(raw), ",", "")
	val, err := strconv.ParseFloat(clean, 64)
	if err != nil || math.IsNaN(val) || math.IsInf(val, 0) {
		return 0
	}
	return val
}

func detectSnapshotSource(text string, defaultCurrency string) (source string, cur string) {
	lower := strings.ToLower(text)
	hasINR := reHasINR.MatchString(text)
	hasUSD := reHasUSD.MatchString(text)

	switch {
	case strings.Contains(lower, "apple pay") || strings.Contains(lower, "apple card") || strings.Contains(lower, "apple cash") ||
		(strings.Contains(lower, "approved") && reExplicitUSD.MatchString(text) && strings.Contains(lower, "wallet")):
		return "Apple Pay", "USD"
	case strings.Contains(lower, "google pay") || strings.Contains(lower, "gpay") || strings.Contains(lower, "upi transaction id"):
		return "GPay", "INR"
	case strings.Contains(lower, "phonepe") || strings.Contains(lower, "powered by yes bank") || strings.Contains(lower, "debited from"):
		return "PhonePe", "INR"
	case strings.Contains(lower, "paytm") || strings.Contains(lower, "paid successfully") || strings.Contains(lower, "upi ref no"):
		return "Paytm", "INR"
	case strings.Contains(lower, "upi") || strings.Contains(lower, "utr") || strings.Contains(lower, "bhim") || hasINR:
		return "UPI", "INR"
	case hasUSD && !hasINR:
		return "Apple Pay", "USD"
	default:
		fallback := NormalizeCurrency(defaultCurrency, "INR")
		if fallback == "USD" {
			return "iOS Shortcut", "USD"
		}
		return "UPI", "INR"
	}
}

func extractSnapshotAmount(text string, defaultCurrency string) (amount float64, currency string, ok bool) {
	inrMatches := reExplicitINR.FindAllStringSubmatch(text, -1)
	usdMatches := reExplicitUSD.FindAllStringSubmatch(text, -1)

	if len(inrMatches) > 0 && defaultCurrency == "INR" {
		if v := parseMoneyNumber(inrMatches[0][1]); v > 0 && v <= MaxAmount {
			return v, "INR", true
		}
	}
	if len(usdMatches) > 0 {
		if v := parseMoneyNumber(usdMatches[0][1]); v > 0 && v <= MaxAmount {
			return v, "USD", true
		}
	}
	if len(inrMatches) > 0 {
		if v := parseMoneyNumber(inrMatches[0][1]); v > 0 && v <= MaxAmount {
			return v, "INR", true
		}
	}

	// Bare currency symbol on one line followed by amount on the very next line (common in iOS OCR)
	lines := strings.Split(text, "\n")
	for i := 0; i < len(lines); i++ {
		trimmed := strings.TrimSpace(lines[i])
		if reBareCurLine.MatchString(trimmed) && i+1 < len(lines) {
			next := strings.TrimSpace(lines[i+1])
			if m := reStandaloneNum.FindStringSubmatch(next); len(m) == 2 {
				if v := parseMoneyNumber(m[1]); v > 0 && v <= MaxAmount {
					cur := "INR"
					if trimmed == "$" || strings.EqualFold(trimmed, "usd") {
						cur = "USD"
					}
					return v, cur, true
				}
			}
		}
	}

	// Fallback standalone numeric amount line (skipping UTR/phone numbers and 4-digit years)
	for _, rawLine := range lines {
		line := strings.TrimSpace(rawLine)
		m := reStandaloneNum.FindStringSubmatch(line)
		if len(m) != 2 {
			continue
		}
		rawNum := strings.ReplaceAll(m[1], ",", "")
		if reDigitsOnly.MatchString(rawNum) {
			// Skip phone numbers, 12-digit UTRs, and plausible calendar years
			if len(rawNum) >= 10 {
				continue
			}
			if len(rawNum) == 4 {
				if yr, err := strconv.Atoi(rawNum); err == nil && yr >= 1990 && yr <= 2100 {
					continue
				}
			}
		}
		v := parseMoneyNumber(m[1])
		if v >= 1 && v <= 10_000_000 {
			return v, defaultCurrency, true
		}
	}

	return 0, defaultCurrency, false
}

func extractSnapshotDate(text string, preferMDY bool, now time.Time) string {
	lower := strings.ToLower(text)
	if strings.Contains(lower, "yesterday") {
		return now.UTC().AddDate(0, 0, -1).Format("2006-01-02")
	}
	if strings.Contains(lower, "today") {
		return now.UTC().Format("2006-01-02")
	}

	if m := reDateDayMonYear.FindStringSubmatch(text); len(m) == 4 {
		if dt, err := buildDate(atoiSafe(m[3]), monthMap[strings.ToLower(m[2])], atoiSafe(m[1])); err == nil {
			return dt
		}
	}
	if m := reDateMonDayYear.FindStringSubmatch(text); len(m) == 4 {
		if dt, err := buildDate(atoiSafe(m[3]), monthMap[strings.ToLower(m[1])], atoiSafe(m[2])); err == nil {
			return dt
		}
	}
	if m := reDateISO.FindStringSubmatch(text); len(m) == 2 {
		if _, err := time.Parse("2006-01-02", m[1]); err == nil {
			return m[1]
		}
	}
	if m := reDateSlash.FindStringSubmatch(text); len(m) == 4 {
		a, b, yr := atoiSafe(m[1]), atoiSafe(m[2]), atoiSafe(m[3])
		if yr < 100 {
			yr += 2000
		}
		var mon, day int
		if a > 12 {
			day, mon = a, b
		} else if b > 12 {
			mon, day = a, b
		} else if preferMDY {
			mon, day = a, b
		} else {
			day, mon = a, b
		}
		if dt, err := buildDate(yr, time.Month(mon), day); err == nil {
			return dt
		}
	}
	if m := reDateDayMon.FindStringSubmatch(text); len(m) == 3 {
		if dt, err := buildDate(now.UTC().Year(), monthMap[strings.ToLower(m[2])], atoiSafe(m[1])); err == nil {
			return dt
		}
	}
	if m := reDateMonDay.FindStringSubmatch(text); len(m) == 3 {
		if dt, err := buildDate(now.UTC().Year(), monthMap[strings.ToLower(m[1])], atoiSafe(m[2])); err == nil {
			return dt
		}
	}

	return now.UTC().Format("2006-01-02")
}

func atoiSafe(s string) int {
	n, _ := strconv.Atoi(s)
	return n
}

func buildDate(year int, month time.Month, day int) (string, error) {
	if year < 1990 || year > 2100 || month < time.January || month > time.December || day < 1 || day > 31 {
		return "", fmt.Errorf("invalid date")
	}
	t := time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	if t.Year() != year || t.Month() != month || t.Day() != day {
		return "", fmt.Errorf("calendar overflow")
	}
	return t.Format("2006-01-02"), nil
}

func cleanMerchantText(raw string) string {
	s := strings.TrimSpace(raw)
	s = reMerchantNoiseTail.ReplaceAllString(s, " ")
	s = strings.Join(strings.Fields(s), " ")
	s = strings.Trim(s, " -·:;.,")
	return truncateRunes(s, 80)
}

func extractSnapshotMerchant(text string, source string) string {
	lines := make([]string, 0)
	for _, raw := range strings.Split(text, "\n") {
		if l := strings.TrimSpace(raw); len([]rune(l)) >= 2 {
			lines = append(lines, l)
		}
	}

	for _, re := range reMerchantExplicit {
		if m := re.FindStringSubmatch(text); len(m) == 2 {
			if cleaned := cleanMerchantText(m[1]); len(cleaned) >= 2 &&
				!reOnlyAmountSymbols.MatchString(cleaned) &&
				!reBoilerplateLine.MatchString(cleaned) &&
				!reNonMerchantStart.MatchString(cleaned) {
				return cleaned
			}
		}
	}

	for i := 0; i < len(lines)-1; i++ {
		if reMerchantHeaderOnly.MatchString(lines[i]) {
			for j := i + 1; j <= i+2 && j < len(lines); j++ {
				next := lines[j]
				if !reOnlyAmountSymbols.MatchString(next) && !reBoilerplateLine.MatchString(next) && !reVpaAny.MatchString(next) {
					if cleaned := cleanMerchantText(next); len(cleaned) >= 2 {
						return cleaned
					}
				}
			}
		}
	}

	if source == "Apple Pay" {
		for _, line := range lines {
			if !reBoilerplateLine.MatchString(line) && !reCardLine.MatchString(line) && !reDateISO.MatchString(line) &&
				!reDateMonDayYear.MatchString(line) && !reDateDayMonYear.MatchString(line) && !reDateSlash.MatchString(line) {
				if cleaned := cleanMerchantText(line); len(cleaned) >= 2 {
					return cleaned
				}
			}
		}
	}

	for _, line := range lines {
		if !reBoilerplateLine.MatchString(line) && !reNonMerchantStart.MatchString(line) && !reOnlyAmountSymbols.MatchString(line) &&
			!reVpaAny.MatchString(line) && !reDateISO.MatchString(line) && !reDateDayMonYear.MatchString(line) &&
			!reDateMonDayYear.MatchString(line) && !reDateSlash.MatchString(line) {
			if cleaned := cleanMerchantText(line); len(cleaned) >= 2 {
				return cleaned
			}
		}
	}

	return "Payment"
}

func extractSnapshotUpiRef(text string) string {
	if m := reUpiRefLabeled.FindStringSubmatch(text); len(m) == 2 {
		return m[1]
	}
	return ""
}

func extractSnapshotVpa(text string) string {
	section := "none"
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		lower := strings.ToLower(line)
		if strings.HasPrefix(lower, "to:") || strings.HasPrefix(lower, "paid to") || strings.HasPrefix(lower, "sent to") {
			section = "to"
		} else if strings.HasPrefix(lower, "from:") || strings.HasPrefix(lower, "debited from") {
			section = "from"
		}
		if section == "from" {
			continue
		}
		if section == "to" {
			if m := reVpaAny.FindStringSubmatch(line); len(m) == 2 {
				return strings.ToLower(m[1])
			}
		}
	}
	// Fallback: match well-known UPI handle suffixes outside "From:" lines
	for _, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		lower := strings.ToLower(line)
		if strings.HasPrefix(lower, "from:") || strings.HasPrefix(lower, "debited from") {
			continue
		}
		if m := reVpaUpiDomain.FindStringSubmatch(line); len(m) == 2 {
			return strings.ToLower(m[1])
		}
	}
	return ""
}

func extractSnapshotLast4(text string) string {
	for _, re := range []*regexp.Regexp{reAcctBank, reAcctAc, reAcctFrom, reAcctEnd} {
		if m := re.FindStringSubmatch(text); len(m) == 2 {
			return m[1]
		}
	}
	return ""
}

// ApplyCaptureCaption parses an optional human caption (e.g. from iOS Shortcut "Ask for Input")
// such as "groceries", "dinner, Alex owes me", or "food, Sam owes 450".
func ApplyCaptureCaption(item *CaptureItemInput, caption string) {
	capClean := strings.TrimSpace(caption)
	if capClean == "" {
		return
	}

	remaining := capClean
	if item.OwedBy == "" && item.OwedAmount == 0 && !item.Reimbursable {
		// Split on comma/semicolon first so leading category stays intact ("dinner, Alex owes me")
		parts := strings.FieldsFunc(capClean, func(r rune) bool {
			return r == ',' || r == ';'
		})
		kept := make([]string, 0, len(parts))
		matchedOwed := false
		for _, part := range parts {
			seg := strings.TrimSpace(part)
			if seg == "" {
				continue
			}
			if !matchedOwed {
				if m := reCaptionOwedNamed.FindStringSubmatch(seg); len(m) == 4 &&
					!strings.EqualFold(strings.TrimSpace(m[1]), "it") &&
					!strings.EqualFold(strings.TrimSpace(m[1]), "this") {
					name := strings.TrimSpace(m[1])
					if name != "" {
						item.OwedBy = truncateRunes(name, 64)
						item.Reimbursable = true
						if amt := parseMoneyNumber(m[2]); amt > 0 {
							item.OwedAmount = amt
						}
						if extra := strings.TrimSpace(m[3]); extra != "" {
							kept = append(kept, extra)
						}
						matchedOwed = true
						continue
					}
				}
				if m := reCaptionOwedAnon.FindStringSubmatch(seg); len(m) == 3 {
					item.Reimbursable = true
					if amt := parseMoneyNumber(m[1]); amt > 0 {
						item.OwedAmount = amt
					}
					if extra := strings.TrimSpace(m[2]); extra != "" {
						kept = append(kept, extra)
					}
					matchedOwed = true
					continue
				}
			}
			kept = append(kept, seg)
		}
		if matchedOwed {
			remaining = strings.TrimSpace(strings.Join(kept, ", "))
		}
	}

	remaining = reTrimPunct.ReplaceAllString(remaining, "")
	if remaining == "" {
		return
	}

	words := strings.Fields(remaining)
	if strings.TrimSpace(item.Category) == "" && len(words) <= 3 && len([]rune(remaining)) <= 32 {
		item.Category = remaining
	} else if strings.TrimSpace(item.Note) == "" {
		item.Note = truncateRunes(capClean, 240)
	}
}

// ParseRawCaptureText extracts structured payment fields from raw screenshot OCR text
// (such as Apple Shortcuts' native "Extract Text from Image" output) plus an optional caption.
func ParseRawCaptureText(rawText, caption, defaultCurrency string, now time.Time) (CaptureItemInput, error) {
	cleaned := strings.ReplaceAll(rawText, "\r\n", "\n")
	cleaned = strings.ReplaceAll(cleaned, "\r", "\n")
	if strings.TrimSpace(cleaned) == "" {
		return CaptureItemInput{}, fmt.Errorf("%w: screenshot text is empty", ErrInvalidPayload)
	}

	source, detectedCur := detectSnapshotSource(cleaned, defaultCurrency)
	amount, currency, ok := extractSnapshotAmount(cleaned, detectedCur)
	if !ok || amount <= 0 {
		return CaptureItemInput{}, fmt.Errorf("%w: could not detect a payment amount from screenshot text", ErrInvalidPayload)
	}

	direction := "debit"
	if reCreditSignal.MatchString(cleaned) {
		direction = "credit"
	}

	preferMDY := source == "Apple Pay" || (currency == "USD" && !strings.Contains(strings.ToLower(cleaned), "upi"))
	item := CaptureItemInput{
		Amount:    amount,
		Merchant:  extractSnapshotMerchant(cleaned, source),
		Date:      extractSnapshotDate(cleaned, preferMDY, now),
		Currency:  currency,
		Direction: direction,
		Source:    source,
	}

	if currency == "INR" {
		item.UpiRef = extractSnapshotUpiRef(cleaned)
		item.Vpa = extractSnapshotVpa(cleaned)
		item.AccountLast4 = extractSnapshotLast4(cleaned)
	} else {
		item.AccountLast4 = extractSnapshotLast4(cleaned)
	}

	ApplyCaptureCaption(&item, caption)
	return item, nil
}
