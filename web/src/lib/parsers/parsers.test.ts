import { describe, expect, it } from 'vitest';
import { parseExtractedText } from './pipeline';
import { resolveDateRange } from '../vault/analytics';

describe('Bank Statement PDF Parsers (SBI, ICICI, BofA, Chase)', () => {
  it('parses State Bank of India (SBI) INR statements and classifies buckets', () => {
    const sbiText = `
      State Bank of India
      Account Statement 2026
      Opening Balance 50,000.00
      12 Oct 2026  12 Oct 2026  TO TRANSFER-UPI/DR/428510023/SWIGGY/YESB  450.00  49,550.00
      13 Oct 2026  13 Oct 2026  TO TRANSFER-UPI/DR/428599911/BLUE TOKAI COFFEE/ICIC  320.00  49,230.00
      14 Oct 2026  14 Oct 2026  TO TRANSFER-UPI/DR/428612345/NETFLIX INDIA/HDFC  649.00  48,581.00
    `;
    const res = parseExtractedText('sbi_oct.pdf', sbiText, false, 'local:pdf.js');
    expect(res.kind).toBe('sbi_statement');
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-12',
      amount: 450,
      currency: 'INR',
      bucketId: 'food',
      direction: 'debit',
    });
    expect(res.transactions[1].bucketId).toBe('beverages');
    expect(res.transactions[2].bucketId).toBe('subscriptions');
    expect(res.transactions[2].isSubscription).toBe(true);
  });

  it('parses ICICI Bank statements', () => {
    const iciciText = `
      ICICI Bank Credit Card Statement
      Statement Period: Oct 2026
      10/10/2026  ZOMATO ORDER BANGALORE  ₹685.50
      11/10/2026  STARBUCKS COFFEE IND  ₹410.00
      12/10/2026  PAYMENT RECEIVED THANK YOU  ₹5,000.00 CR
    `;
    const res = parseExtractedText('icici_card.pdf', iciciText, false, 'local:pdf.js');
    expect(res.kind).toBe('icici_statement');
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({ amount: 685.5, currency: 'INR', bucketId: 'food' });
    expect(res.transactions[1]).toMatchObject({ amount: 410, currency: 'INR', bucketId: 'beverages' });
    expect(res.transactions[2].direction).toBe('credit');
  });

  it('parses Bank of America (USD) statements', () => {
    const bofaText = `
      Bank of America Advantage Banking
      Statement 2026
      Withdrawals and other subtractions
      10/08/26  CHIPOTLE ONLINE SAN FRANCISCO CA  -16.45
      10/09/26  SPOTIFY USA NEW YORK NY  -11.99
      Deposits and other additions
      10/10/26  PAYROLL DIRECT DEPOSIT  3,500.00
    `;
    const res = parseExtractedText('bofa.pdf', bofaText, false, 'local:pdf.js');
    expect(res.kind).toBe('bofa_statement');
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-08',
      amount: 16.45,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food',
    });
    expect(res.transactions[1].bucketId).toBe('subscriptions');
    expect(res.transactions[2].direction).toBe('credit');
  });

  it('does not misclassify BofA statements mentioning Robinhood transfers and brokerage disclaimers as investment PDFs', () => {
    const bofaWithRh = `
      Bank of America Advantage Banking
      Statement Period 05/10/2026 to 06/09/2026
      Beginning balance: $4,200.00
      Deposits and other additions
      05/18/26  Zelle payment from SYED AHMED  50.00
      05/22/26  Berkshire Grey I Des:Payroll  1,931.65
      Withdrawals and other subtractions
      05/12/26  Pmnt Sent 0511 Robinhood Brokerage  -500.00
      05/15/26  STARBUCKS STORE 1234  -6.25
      Ending balance: $5,675.40
      Investment products provided by Merrill Lynch brokerage and mutual fund units are not FDIC insured.
    `;
    const res = parseExtractedText('eStmt_2026-06-09.pdf', bofaWithRh, false, 'local:pdf.js');
    expect(res.kind).toBe('bofa_statement');
    expect(res.warnings).toHaveLength(0);
    expect(res.transactions).toHaveLength(4);
    expect(res.transactions[0].bucketId).toBe('transfers');
    expect(res.transactions[2].amount).toBe(500);
    expect(res.transactions[3].bucketId).toBe('beverages');
  });

  it('parses Chase Sapphire card statements', () => {
    const chaseText = `
      JPMorgan Chase Bank — Sapphire Preferred
      Opening/Closing Date 09/15/26 - 10/14/26
      ACCOUNT ACTIVITY
      10/02  PHILZ COFFEE PALO ALTO CA  6.75
      10/05  OPENAI *CHATGPT SUBSCR  20.00
      10/09  PAYMENT THANK YOU - WEB  -450.00
    `;
    const res = parseExtractedText('chase.pdf', chaseText, false, 'local:pdf.js');
    expect(res.kind).toBe('chase_statement');
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-02',
      amount: 6.75,
      currency: 'USD',
      bucketId: 'beverages',
    });
    expect(res.transactions[1]).toMatchObject({
      amount: 20,
      bucketId: 'subscriptions',
      isSubscription: true,
    });
    expect(res.transactions[2].direction).toBe('credit');
  });
});

describe('Payment Screenshot OCR Parsers (Apple Pay, GPay, PhonePe, Paytm)', () => {
  it('parses Apple Pay screenshot text', () => {
    const appleText = `
      Done
      Sweetgreen
      $18.92
      Approved
      Oct 14, 2026
      Apple Pay • Visa 4242
    `;
    const res = parseExtractedText('IMG_1021.PNG', appleText, true, 'local:tesseract.js');
    expect(res.kind).toBe('apple_pay_screenshot');
    expect(res.transactions[0]).toMatchObject({
      merchant: 'Sweetgreen',
      amount: 18.92,
      currency: 'USD',
      date: '2026-10-14',
      bucketId: 'food',
    });
  });

  it('parses GPay, PhonePe, and Paytm UPI screenshot texts', () => {
    const gpay = `
      Google Pay
      Paid to Third Wave Coffee
      ₹280
      Completed • 18 Oct 2026
      UPI transaction ID 429182736451
    `;
    const gRes = parseExtractedText('gpay.png', gpay, true, 'local:tesseract.js');
    expect(gRes.kind).toBe('gpay_screenshot');
    expect(gRes.transactions[0]).toMatchObject({
      amount: 280,
      currency: 'INR',
      bucketId: 'beverages',
    });

    const phonepe = `
      PhonePe
      Transaction Successful
      Paid to
      Zomato Foods
      ₹540.00
      Debited from SBI XX1234
      19 Oct 2026
    `;
    const pRes = parseExtractedText('phonepe.png', phonepe, true, 'local:tesseract.js');
    expect(pRes.kind).toBe('phonepe_screenshot');
    expect(pRes.transactions[0]).toMatchObject({
      merchant: 'Zomato Foods',
      amount: 540,
      currency: 'INR',
      bucketId: 'food',
    });

    const paytm = `
      Paytm
      Paid Successfully
      To Chaayos Cafe
      Rs. 195
      UPI Ref No 987654321012
      20 Oct 2026
    `;
    const ptRes = parseExtractedText('paytm.png', paytm, true, 'local:tesseract.js');
    expect(ptRes.kind).toBe('paytm_screenshot');
    expect(ptRes.transactions[0]).toMatchObject({
      amount: 195,
      currency: 'INR',
      bucketId: 'beverages',
    });
  });
});

describe('Auto-Detected Investment PDF Parser', () => {
  it('auto-detects and parses Indian CAMS Mutual Fund CAS PDFs without manual format hints', () => {
    const casText = `
      CAMS Consolidated Account Statement
      Folio No: 12345678 / 99
      Parag Parikh Flexi Cap Fund Direct Plan Growth - ISIN: INF879O01027
      Closing Unit Balance: 1,245.678  NAV on 15-Oct-2026: INR 84.50
      Total Cost Value: INR 78,500.00  Market Value on 15-Oct-2026: INR 105,259.79
    `;
    const res = parseExtractedText('cas_oct.pdf', casText, false, 'local:pdf.js');
    expect(res.kind).toBe('investment_statement');
    expect(res.holdings).toHaveLength(1);
    expect(res.holdings[0]).toMatchObject({
      symbol: 'INF879O01027',
      assetClass: 'mutual_fund',
      currency: 'INR',
      marketValue: 105259.79,
      costBasis: 78500,
    });
  });

  it('auto-detects and parses US Brokerage statements (Robinhood / Fidelity)', () => {
    const rhText = `
      Robinhood Securities Brokerage Statement
      Portfolio Holdings Summary — Market Value & Cost Basis
      Symbol   Description         Quantity   Avg Cost   Price     Market Value
      AAPL     Apple Inc           20.00      $175.00    $225.00   $4,500.00
      VOO      Vanguard S&P 500    10.00      $450.00    $520.00   $5,200.00
    `;
    const res = parseExtractedText('robinhood_oct.pdf', rhText, false, 'local:pdf.js');
    expect(res.kind).toBe('investment_statement');
    expect(res.holdings).toHaveLength(2);
    expect(res.holdings[0]).toMatchObject({
      symbol: 'AAPL',
      assetClass: 'equity',
      currency: 'USD',
      marketValue: 4500,
    });
    expect(res.holdings[1]).toMatchObject({
      symbol: 'VOO',
      assetClass: 'etf',
      currency: 'USD',
      marketValue: 5200,
    });
  });
});

describe('Rolling Window, Custom Billing Cycle, and YTD Math', () => {
  it('computes custom billing cycle (25th to 24th) and custom rolling days accurately', () => {
    const oct10 = new Date(2026, 9, 10); // Oct 10, 2026
    const cycle = resolveDateRange('cycle', { billingCycleStartDay: 25, customRollingDays: 45 }, oct10);
    expect(cycle.start).toBe('2026-09-25');
    expect(cycle.end).toBe('2026-10-10');

    const custom = resolveDateRange('custom_days', { billingCycleStartDay: 25, customRollingDays: 45 }, oct10);
    expect(custom.days).toBe(45);
    expect(custom.end).toBe('2026-10-10');

    const ytd = resolveDateRange('ytd', { billingCycleStartDay: 1, customRollingDays: 30 }, oct10);
    expect(ytd.start).toBe('2026-01-01');

    const fy = resolveDateRange('fy', { billingCycleStartDay: 1, customRollingDays: 30 }, oct10);
    expect(fy.start).toBe('2026-04-01');
  });
});
