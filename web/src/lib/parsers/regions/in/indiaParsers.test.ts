import { describe, expect, it } from 'vitest';
import { detectBankKind, normalizeDateString } from '../../bankParsers';
import { isLikelyCsvText, parseCsvStatementText } from '../../csvParser';
import { parseExtractedText } from '../../pipeline';
import { inferStatementPeriod } from '../../shared/statementUtils';

describe('India ICICI Statement Parsers & Confidence Suggestions (Synthetic Fixtures)', () => {
  it('supports dot-separated numeric dates without altering US date priority', () => {
    expect(normalizeDateString('27.11.2026', 2026, false)).toBe('2026-11-27');
    expect(normalizeDateString('05.11.2026', 2026, false)).toBe('2026-11-05');
    expect(normalizeDateString('11.05.2026', 2026, true)).toBe('2026-11-05');

    // Lowest-priority dot-date fallback in inferStatementPeriod
    expect(inferStatementPeriod('Statement 01.11.2026 to 30.11.2026')).toMatchObject({
      year: 2026,
      closingMonth: 11,
      closingDay: 30,
      closingDate: '2026-11-30',
    });
    // Existing US month-name range still takes precedence over any dot date
    expect(
      inferStatementPeriod('October 14, 2026 through November 12, 2026 Ref 01.02.2026'),
    ).toMatchObject({
      year: 2026,
      closingMonth: 11,
      closingDay: 12,
      closingDate: '2026-11-12',
    });
  });

  it('parses ICICI Detailed Account PDF with multi-line rows, running-balance direction, and confidence levels', () => {
    const iciciDetailedPdf = `
      ICICI Bank
      Detailed Statement
      Statement Period: 27.11.2026 to 30.11.2026
      Opening Balance 5,98,089.82
      S No.  Transaction Date  Cheque Number  Transaction Remarks  Withdrawal Amount (INR)  Deposit Amount (INR)  Balance (INR)
      ARJUN K
      1  27.11.2026  UPI/ARJUN K/arjunk@okaxis/Tea/HDFC  80.00  5,98,009.82
      BANK/100000000001/ICI00001111222233334444555566660001
      Fastspring
      2  27.11.2026  UPI/FSPRING/fastspring@icici/App/ICICI  58.00  5,97,951.82
      BANK/100000000002/ICI00001111222233334444555566660002
      3  27.11.2026  BLINKIT  249.00  5,97,702.82
      UPI/BLINKIT/blinkit@icici/UPI/ICICI/100000000003/ICI00001111222233334444555566660003
      FRESH MART
      4  28.11.2026  UPI/FRESH MART/freshmart@ybl/Groceries/AXIS  1,450.00  5,96,252.82
      BANK/100000000004/ICI00001111222233334444555566660004
      SIZZLING BOWL
      5  28.11.2026  UPI/SIZZLING BOWL/sizzling@okhdfcbank/UPI/HDFC  620.00  5,95,632.82
      BANK/100000000005/ICI00001111222233334444555566660005
      SBI Cards
      6  29.11.2026  UPI/SBICARD/sbicards@icici/Card Bill/SBI  17,273.00  5,78,359.82
      BANK/100000000006/ICI00001111222233334444555566660006
      ROHAN D
      7  29.11.2026  UPI/ROHAN D/rohand@ibl/UPI/KOTAK  15,000.00  5,63,359.82
      BANK/100000000007/ICI00001111222233334444555566660007
      ACME VENTURES
      8  30.11.2026  MMT/IMPS/100000000008/INVOICE/  65,400.00  6,28,759.82
      ACME VENTURES/HDFC0001234
      PRIYA M
      9  30.11.2026  UPI/PRIYA M/priyam@oksbi/UPI/SBI  350.00  6,28,409.82
      BANK/100000000009/ICI00001111222233334444555566660009
    `;

    // "SBI Cards" in a row remark must NOT flip the bank account statement into a credit card
    const res = parseExtractedText('icici_detailed.pdf', iciciDetailedPdf, false, 'local:pdf.js');
    expect(res.kind).toBe('icici_statement');
    expect(res.accountHint?.type).toBe('savings');
    expect(res.accountHint?.currency).toBe('INR');
    expect(res.transactions).toHaveLength(9);

    // 1. Small P2P UPI (₹80)
    expect(res.transactions[0]).toMatchObject({
      date: '2026-11-27',
      merchant: 'Arjun K',
      amount: 80,
      currency: 'INR',
      direction: 'debit',
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'other',
      selected: true,
    });
    expect(res.transactions[0].suggestedAlternatives).toContain('beverages-coffee');

    // 2. Fastspring -> subscriptions high confidence
    expect(res.transactions[1]).toMatchObject({
      date: '2026-11-27',
      merchant: 'Fastspring',
      amount: 58,
      direction: 'debit',
      bucketId: 'subscriptions',
      isSubscription: true,
      categoryConfidence: 'high',
      needsCategoryReview: false,
      selected: true,
    });

    // 3. Top-aligned BLINKIT -> groceries high confidence
    expect(res.transactions[2]).toMatchObject({
      date: '2026-11-27',
      merchant: 'Blinkit',
      amount: 249,
      direction: 'debit',
      bucketId: 'groceries',
      categoryConfidence: 'high',
      needsCategoryReview: false,
      selected: true,
    });

    // 4. FRESH MART -> groceries medium confidence needing confirmation
    expect(res.transactions[3]).toMatchObject({
      date: '2026-11-28',
      merchant: 'Fresh Mart',
      amount: 1450,
      direction: 'debit',
      bucketId: 'groceries',
      categoryConfidence: 'medium',
      needsCategoryReview: true,
      suggestedBucketId: 'groceries',
      selected: true,
    });
    expect(res.transactions[3].suggestionReason).toMatch(/mart/i);

    // 5. SIZZLING BOWL -> medium confidence review suggesting Dining Out
    expect(res.transactions[4]).toMatchObject({
      date: '2026-11-28',
      merchant: 'Sizzling Bowl',
      amount: 620,
      direction: 'debit',
      categoryConfidence: 'medium',
      needsCategoryReview: true,
      suggestedBucketId: 'food-dining',
      selected: true,
    });

    // 6. SBI Cards -> neutral card bill transfer, high confidence, unchecked
    expect(res.transactions[5]).toMatchObject({
      date: '2026-11-29',
      merchant: 'SBI Cards',
      amount: 17273,
      direction: 'debit',
      bucketId: 'transfers',
      categoryConfidence: 'high',
      needsCategoryReview: false,
      selected: false,
    });

    // 7. Large P2P UPI (₹15,000) -> suggests transfers, stays selected for user confirmation
    expect(res.transactions[6]).toMatchObject({
      date: '2026-11-29',
      merchant: 'Rohan D',
      amount: 15000,
      direction: 'debit',
      bucketId: 'transfers',
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'transfers',
      selected: true,
    });
    expect(res.transactions[6].suggestedAlternatives).toEqual(['housing', 'other', 'shopping']);

    // 8. Incoming IMPS deposit (₹65,400) -> credit, income-other, selected: true, review flagged
    expect(res.transactions[7]).toMatchObject({
      date: '2026-11-30',
      merchant: 'Acme Ventures',
      amount: 65400,
      direction: 'credit',
      bucketId: 'income-other',
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'income-other',
      suggestedAlternatives: ['income-salary', 'transfers'],
      selected: true,
    });

    // 9. General P2P UPI (₹350) -> low confidence review
    expect(res.transactions[8]).toMatchObject({
      date: '2026-11-30',
      merchant: 'Priya M',
      amount: 350,
      direction: 'debit',
      categoryConfidence: 'low',
      needsCategoryReview: true,
      suggestedBucketId: 'other',
      selected: true,
    });
  });

  it('auto-detects reverse-chronological ICICI statements using exact balance deltas', () => {
    const descStatement = `
      ICICI Bank
      S No.  Transaction Date  Cheque Number  Transaction Remarks  Withdrawal Amount (INR)  Deposit Amount (INR)  Balance (INR)
      1  30.11.2026  MMT/IMPS/200000000002/INVOICE/ACME VENTURES/HDFC0001234  65,400.00  6,63,289.82
      2  27.11.2026  UPI/KAVYA TRADERS/kavyatraders@okaxis/Order/ICICI/200000000001/ICI00112233445566778899  500.00  5,97,889.82
    `;

    const res = parseExtractedText('icici_desc.pdf', descStatement, false, 'local:pdf.js');
    expect(res.kind).toBe('icici_statement');
    expect(res.transactions).toHaveLength(2);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-11-30',
      merchant: 'Acme Ventures',
      amount: 65400,
      direction: 'credit',
      bucketId: 'income-other',
      selected: true,
      needsCategoryReview: true,
    });
    expect(res.transactions[1]).toMatchObject({
      date: '2026-11-27',
      merchant: 'Kavya Traders',
      amount: 500,
      direction: 'debit',
      needsCategoryReview: true,
    });
  });

  it('parses ICICI Credit Card PDF with DD.MM.YYYY, SerNo., Reward Points, and CR credits', () => {
    const iciciCardPdf = `
      Amazon Pay ICICI Credit Card Statement
      Total Amount Due INR 4,299.00
      Minimum Amount Due INR 215.00
      Date  SerNo.  Transaction Details  Reward Points  Amount (in INR)
      14.11.2026  9012345678  BLINKIT GROCERIES BANGALORE  12  849.00
      15.11.2026  9012345679  SWIGGY ORDER
      HYDERABAD IN  28  550.00
      18.11.2026  9012345680  PAYMENT RECEIVED THANK YOU  0  3,000.00 CR
      20.11.2026  9012345681  APOLLO PHARMACY CHENNAI  5  420.00
    `;

    const res = parseExtractedText('icici_amazon_pay.pdf', iciciCardPdf, false, 'local:pdf.js');
    expect(res.kind).toBe('icici_statement');
    expect(res.accountHint?.type).toBe('credit_card');
    expect(res.accountHint?.currency).toBe('INR');
    expect(res.transactions).toHaveLength(4);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-11-14',
      amount: 849,
      direction: 'debit',
      bucketId: 'groceries',
      categoryConfidence: 'high',
      needsCategoryReview: false,
    });
    expect(res.transactions[1]).toMatchObject({
      date: '2026-11-15',
      amount: 550,
      direction: 'debit',
      bucketId: 'food-delivery',
      categoryConfidence: 'high',
      needsCategoryReview: false,
    });
    expect(res.transactions[2]).toMatchObject({
      date: '2026-11-18',
      amount: 3000,
      direction: 'credit',
      bucketId: 'transfers',
      selected: false,
    });
    expect(res.transactions[3]).toMatchObject({
      date: '2026-11-20',
      amount: 420,
      direction: 'debit',
      bucketId: 'health',
    });
  });

  it('routes tabular ICICI OCR screenshots through the bank statement parser', () => {
    const ocrText = `
      S No. | Transaction Date | Cheque Number | Transaction Remarks | Withdrawal Amount (INR) | Deposit Amount (INR) | Balance (INR)
      ARJUN K
      | 27.11.2026 | | UPI/ARJUN K/arjunk@okaxis/UPI/HDFC | 200.00 | | 5,97,889.82
      BANK/100000000010/ICI00001111222233334444555566660010
      BLINKIT
      2 28.112026 | | UPI/BLINKIT/blinkit@icici/UPI/ICICI/100000000011/ICI00001111222233334444555566660011 | 499.00 | | 5,97,390.82
      ACME VENTURES
      3 | 30.11.2026 | | MMT/IMPS/100000000012/PAYOUT/ACME VENTURES/HDFC0001234 | | 25,000.00 | 6,22,390.82
    `;

    const res = parseExtractedText('icici_screenshot.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('icici_statement');
    expect(res.accountHint?.type).toBe('savings');
    expect(res.accountHint?.currency).toBe('INR');
    expect(res.warnings).toHaveLength(0);
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-11-27',
      merchant: 'Arjun K',
      amount: 200,
      direction: 'debit',
      needsCategoryReview: true,
    });
    expect(res.transactions[1]).toMatchObject({
      date: '2026-11-28',
      merchant: 'Blinkit',
      amount: 499,
      direction: 'debit',
      bucketId: 'groceries',
      categoryConfidence: 'high',
      needsCategoryReview: false,
    });
    expect(res.transactions[2]).toMatchObject({
      date: '2026-11-30',
      merchant: 'Acme Ventures',
      amount: 25000,
      direction: 'credit',
      bucketId: 'income-other',
      selected: true,
      needsCategoryReview: true,
    });
  });

  it('parses ICICI NetBanking Account CSV and ICICI Credit Card CSV exports', () => {
    const accountCsv = [
      'S No.,Value Date,Transaction Date,Cheque Number,Transaction Remarks,Withdrawal Amount (INR ),Deposit Amount (INR ),Balance (INR )',
      '1,27.11.2026,27.11.2026,,UPI/BLINKIT/blinkit@icici/UPI/ICICI/100000000021/ICI0000111122223333,349.00,,597540.82',
      '2,28.11.2026,28.11.2026,,UPI/FRESH MART/freshmart@ybl/Groceries/AXIS/100000000022/ICI0000111122223334,1200.00,,596340.82',
      '3,29.11.2026,29.11.2026,,UPI/SBICARD/sbicards@icici/Card Bill/SBI/100000000023/ICI0000111122223335,17273.00,,579067.82',
      '4,30.11.2026,30.11.2026,,MMT/IMPS/100000000024/INVOICE/ACME VENTURES/HDFC0001234,,65400.00,644467.82',
    ].join('\n');

    expect(isLikelyCsvText('export.txt', accountCsv)).toBe(true);
    const accRes = parseCsvStatementText('icici_account.csv', accountCsv);
    expect(accRes.kind).toBe('icici_statement');
    expect(accRes.accountHint).toMatchObject({
      institution: 'ICICI Bank',
      type: 'savings',
      currency: 'INR',
      endingBalance: 644467.82,
      balanceAsOf: '2026-11-30',
    });
    expect(accRes.transactions).toHaveLength(4);
    expect(accRes.transactions[0]).toMatchObject({
      date: '2026-11-27',
      merchant: 'Blinkit',
      amount: 349,
      direction: 'debit',
      bucketId: 'groceries',
      categoryConfidence: 'high',
      needsCategoryReview: false,
    });
    expect(accRes.transactions[1]).toMatchObject({
      date: '2026-11-28',
      merchant: 'Fresh Mart',
      amount: 1200,
      direction: 'debit',
      bucketId: 'groceries',
      categoryConfidence: 'medium',
      needsCategoryReview: true,
    });
    expect(accRes.transactions[2]).toMatchObject({
      date: '2026-11-29',
      amount: 17273,
      direction: 'debit',
      bucketId: 'transfers',
      selected: false,
      categoryConfidence: 'high',
    });
    expect(accRes.transactions[3]).toMatchObject({
      date: '2026-11-30',
      merchant: 'Acme Ventures',
      amount: 65400,
      direction: 'credit',
      bucketId: 'income-other',
      selected: true,
      needsCategoryReview: true,
    });

    const cardCsv = [
      'Date,Sr.No.,Transaction Details,Reward Point,Intl.Amount,Amount(in INR),BillingAmountSign',
      '14/11/2026,8001,ZOMATO BANGALORE,10,,480.00,DR',
      '18/11/2026,8002,PAYMENT RECEIVED THANK YOU,0,,2500.00,CR',
    ].join('\n');

    const cardRes = parseCsvStatementText('icici_card.csv', cardCsv);
    expect(cardRes.kind).toBe('icici_statement');
    expect(cardRes.accountHint).toMatchObject({
      institution: 'ICICI Bank',
      type: 'credit_card',
      currency: 'INR',
    });
    expect(cardRes.transactions).toHaveLength(2);
    expect(cardRes.transactions[0]).toMatchObject({
      date: '2026-11-14',
      amount: 480,
      currency: 'INR',
      direction: 'debit',
      bucketId: 'food-delivery',
      categoryConfidence: 'high',
      needsCategoryReview: false,
    });
    expect(cardRes.transactions[1]).toMatchObject({
      date: '2026-11-18',
      amount: 2500,
      currency: 'INR',
      direction: 'credit',
      bucketId: 'transfers',
      selected: false,
    });
  });

  it('never misclassifies US bank, card, or brokerage statements as ICICI', () => {
    const bofaText = `
      Bank of America Adv SafeBalance Banking
      for May 9, 2026 to June 9, 2026
      05/12/26  CHECKCARD 0511 ICICI SPICES BOSTON MA  -24.50
      05/14/26  PAYROLL DIRECT DEPOSIT  2,500.00
    `;
    expect(detectBankKind(bofaText).kind).toBe('bofa_statement');

    const chaseText = `
      Chase Sapphire Preferred
      Statement Closing Date 06/17/2026
      New Balance Total $240.00
      06/10  CORAL REEF RESTAURANT  45.00
    `;
    expect(detectBankKind(chaseText).kind).toBe('chase_statement');

    const rhGoldCsv = [
      'Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description',
      '06/10/2026,12:00 PM,Alex,14.50,43,120.00,Posted,Purchase,Chipotle,Transaction details: lunch',
    ].join('\n');
    expect(parseCsvStatementText('rh_gold.csv', rhGoldCsv).kind).toBe('robinhood_card_csv');

    const rhBrokCsv = [
      'Activity Date,Process Date,Settle Date,Instrument,Description,Trans Code,Quantity,Price,Amount',
      '06/10/2026,06/10/2026,06/11/2026,VOO,Vanguard S&P 500 ETF,Buy,1,$500.00,($500.00)',
    ].join('\n');
    expect(parseCsvStatementText('rh_brokerage.csv', rhBrokCsv).kind).toBe('robinhood_brokerage_csv');
  });

  it('extracts 12-digit upiRef and VPA from ICICI/SBI statements and GPay OCR, marks own UPI handles as transfers, and detects merchant QR VPAs', () => {
    const iciciCsv = [
      'S No.,Transaction Date,Transaction Remarks,Withdrawal Amount (INR),Deposit Amount (INR),Balance (INR)',
      '1,27/11/2026,UPI/SHOP DEMO/XX1122@okbizax/UPI/AXIS BANK/111222333444/ICI00112233aabb,276.00,,50000.00',
      '2,28/11/2026,UPI/ALEX DEMO/XX4321@oksbi/UPI/State Bank/555666777888/ICI00445566ccdd,15000.00,,35000.00',
    ].join('\n');

    const res = parseCsvStatementText('icici_upi.csv', iciciCsv, [], {
      ownUpiHandles: ['4321@oksbi'],
    });
    expect(res.transactions).toHaveLength(2);
    expect(res.transactions[0]).toMatchObject({
      upiRef: '111222333444',
      vpa: 'xx1122@okbizax',
      suggestionReason: 'UPI merchant QR — pick category',
      needsCategoryReview: true,
    });
    expect(res.transactions[1]).toMatchObject({
      upiRef: '555666777888',
      vpa: 'xx4321@oksbi',
      bucketId: 'transfers',
      selected: false,
      categoryConfidence: 'high',
      needsCategoryReview: false,
    });

    const sbiText = [
      'State Bank of India',
      'Account Statement 01/11/2026 to 30/11/2026',
      '28/11/2026  UPI/DR/222333444555/ALEXDEMO/oksbi/xx4321@oksbi  500.00  14500.00',
    ].join('\n');
    const sbiRes = parseExtractedText('sbi_upi.pdf', sbiText, false, 'local:pdf.js', [], {
      ownUpiHandles: ['4321@oksbi'],
    });
    expect(sbiRes.transactions[0]).toMatchObject({
      upiRef: '222333444555',
      vpa: 'xx4321@oksbi',
      bucketId: 'transfers',
      selected: false,
    });

    const gpayOcr = [
      'To Demo Medical and General Store',
      '₹200',
      'Completed',
      '29 Dec 2026, 12:34 am',
      'State Bank of India 9876',
      'UPI reference number',
      '111222333444',
      'To: Demo Medical and General Store',
      '••••7788@ybl on PhonePe',
      'From: Sample User (State Bank of India)',
      '••••9876@okicici on Google Pay',
      'Google Pay',
    ].join('\n');
    const gpayRes = parseExtractedText('gpay_receipt.png', gpayOcr, true, 'local:tesseract.js');
    expect(gpayRes.transactions).toHaveLength(1);
    expect(gpayRes.transactions[0]).toMatchObject({
      amount: 200,
      currency: 'INR',
      upiRef: '111222333444',
      vpa: '••••7788@ybl',
      accountLast4: '9876',
      bucketId: 'health',
    });
  });
});
