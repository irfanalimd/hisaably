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
      bucketId: 'food-delivery',
      direction: 'debit',
    });
    expect(res.transactions[1].bucketId).toBe('beverages-coffee');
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
    expect(res.transactions[0]).toMatchObject({ amount: 685.5, currency: 'INR', bucketId: 'food-delivery' });
    expect(res.transactions[1]).toMatchObject({ amount: 410, currency: 'INR', bucketId: 'beverages-coffee' });
    expect(res.transactions[2].direction).toBe('credit');
  });

  it('parses Bank of America Checking AND Credit Card statements distinctly', () => {
    const bofaChecking = `
      Bank of America Advantage Banking
      Statement 2026
      Withdrawals and other subtractions
      10/08/26  CHIPOTLE ONLINE SAN FRANCISCO CA  -16.45
      10/09/26  SPOTIFY USA NEW YORK NY  -11.99
      10/11/26  CHASE CREDIT CRD EPAY  -650.00
      Deposits and other additions
      10/10/26  PAYROLL DIRECT DEPOSIT  3,500.00
    `;
    const res = parseExtractedText('bofa_checking.pdf', bofaChecking, false, 'local:pdf.js');
    expect(res.kind).toBe('bofa_statement');
    expect(res.kindLabel).toBe('BofA Checking');
    expect(res.transactions).toHaveLength(4);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-08',
      amount: 16.45,
      currency: 'USD',
      direction: 'debit',
      bucketId: 'food-dining',
    });
    expect(res.transactions[1].bucketId).toBe('subscriptions');
    // In the complete BofA + Chase + Robinhood ecosystem, Chase card payoffs default to neutral transfers;
    // passing treatChasePaymentsAsTransfer: false opts out if Chase card statements aren't tracked.
    expect(res.transactions[2]).toMatchObject({ direction: 'debit', bucketId: 'transfers', selected: false });
    expect(res.transactions[3]).toMatchObject({
      direction: 'credit',
      bucketId: 'income-salary',
      selected: true,
    });

    const withoutChaseTracked = parseExtractedText(
      'bofa_checking.pdf',
      bofaChecking,
      false,
      'local:pdf.js',
      [],
      { treatChasePaymentsAsTransfer: false },
    );
    expect(withoutChaseTracked.transactions[2]).toMatchObject({ bucketId: 'other', selected: true });

    const bofaCard = `
      Bank of America Customized Cash Rewards
      Statement Closing Date 06/17/2026
      New Balance Total $56.49
      Total Credit Line $10,000.00
      Minimum Payment Due $35.00
      Payments and Other Credits
      06/12  06/12  ONLINE/MOBILE RECURRING FROM SAV 7854  8326  1753  −21.27
      06/12  06/13  PAYMENT FROM CHK 7825 CONF#11y3918s9  3399  1753  −150.00
      Purchases and Adjustments
      05/24  05/25  RAO NHStateParks 888-232-2593 NH  3600  1753  16.00
      05/27  05/28  AMAZON MKTPL*9O17Y8SF3 Amzn.com/billWA  4834  1753  133.43
      06/05  06/05  AMAZON RETA* VG6YD9N23 WWW.AMAZON.COWA  2120  1753  7.15
      06/15  06/16  OPENAI OPENAI.COM CA  8180  1753  21.25
    `;
    const cardRes = parseExtractedText('bofa_card.pdf', bofaCard, false, 'local:pdf.js');
    expect(cardRes.accountHint).toMatchObject({
      institution: 'Bank of America',
      type: 'credit_card',
      last4: '1753',
      endingBalance: 56.49,
      creditLimit: 10000,
      statementCloseDay: 17,
    });
    expect(cardRes.transactions).toHaveLength(6);
    // Unicode minus payments parsed as neutral credit transfers
    expect(cardRes.transactions[0]).toMatchObject({ direction: 'credit', amount: 21.27, bucketId: 'transfers', selected: false });
    expect(cardRes.transactions[1]).toMatchObject({ direction: 'credit', amount: 150, bucketId: 'transfers', selected: false });
    expect(cardRes.transactions[2]).toMatchObject({ amount: 16, bucketId: 'entertainment', selected: true });
    expect(cardRes.transactions[3]).toMatchObject({ amount: 133.43, bucketId: 'shopping', selected: true });
    expect(cardRes.transactions[4]).toMatchObject({ amount: 7.15, bucketId: 'shopping', selected: true });
    expect(cardRes.transactions[5]).toMatchObject({ amount: 21.25, bucketId: 'subscriptions', selected: true });
  });

  it('parses real BofA SafeBalance Checking and BofA Savings statements with occurrence-aware dedup', () => {
    const bofaChecking = `
      Your Adv SafeBalance Banking
      BofA Rewards Preferred Plus
      for May 9, 2026 to June 9, 2026
      Ending balance on June 9, 2026 $2,128.82
      Deposits and other additions
      05/22/26  Berkshire Grey, DES:Expensify ID:R00UIRt0vUyM  2,856.73
      05/22/26  BERKSHIRE GREY I DES:PAYROLL ID:659078462116KJV  1,931.65
      05/28/26  IRS TREAS 310 DES: TAX REF ID:00918  2,798.00
      Withdrawals and other subtractions
      ATM and debit card subtractions
      05/12/26  PMNT SENT 0511 RH BROKERAGE DEPOSIT ROBINHOOD.COMCA  -500.00
      05/12/26  PMNT SENT 0511 RH BROKERAGE DEPOSIT ROBINHOOD.COMCA  -500.00
      05/26/26  BKOFAMERICA ATM 05/23 #000002707 WITHDRWL QUINCY CVS STORE QUINCY MA  -100.00
      06/05/26  PURCHASE 0604 APPLE.COM/BILL 866-712-7753 CA  -2.19
      Other subtractions
      05/12/26  KELLEY & RYAN DES:MUNICIPAL ID:000000008030250  -789.24
      05/22/26  HONDA PMT DES:8005435636 ID:2WBABMXFL598P9X  -718.44
      05/26/26  Online Banking transfer to SAV 7854 Confirmation# 827559851  -3,800.00
      05/29/26  Robinhood Card DES:Payment ID: INDN:MOHAMMED IRFAN ALI  -25.00
      06/05/26  Zelle payment to Osayd Conf# wpcnbutd8  -1,600.00
    `;
    const chkRes = parseExtractedText('bofa_chk.pdf', bofaChecking, false, 'local:pdf.js');
    expect(chkRes.accountHint).toMatchObject({
      type: 'checking',
      endingBalance: 2128.82,
      balanceAsOf: '2026-06-09',
    });
    expect(chkRes.transactions[0]).toMatchObject({ direction: 'credit', amount: 2856.73, bucketId: 'income-other', selected: true });
    expect(chkRes.transactions[1]).toMatchObject({ direction: 'credit', amount: 1931.65, bucketId: 'income-salary', selected: true });
    expect(chkRes.transactions[2]).toMatchObject({ direction: 'credit', amount: 2798, bucketId: 'income-other', selected: true });
    // Two identical $500 Robinhood deposits on same day must get distinct occurrence hashes!
    expect(chkRes.transactions[3]).toMatchObject({ amount: 500, bucketId: 'investments', selected: true });
    expect(chkRes.transactions[4]).toMatchObject({ amount: 500, bucketId: 'investments', selected: true });
    expect(chkRes.transactions[3].importedHash).not.toBe(chkRes.transactions[4].importedHash);
    // ATM at CVS Store must NOT be classified as Health!
    expect(chkRes.transactions[5].bucketId).toBe('other');
    expect(chkRes.transactions[6].bucketId).toBe('subscriptions');
    expect(chkRes.transactions[7].bucketId).toBe('utilities');
    expect(chkRes.transactions[8]).toMatchObject({ amount: 718.44, bucketId: 'loans-auto', selected: true });
    expect(chkRes.transactions[9]).toMatchObject({ amount: 3800, bucketId: 'transfers', selected: false });
    expect(chkRes.transactions[10]).toMatchObject({ amount: 25, bucketId: 'transfers', selected: false });
    expect(chkRes.transactions[11]).toMatchObject({ amount: 1600, direction: 'debit', selected: true });

    const bofaSavings = `
      Account summary
      Beginning balance on May 16, 2026 $1,203.38
      Ending balance on June 16, 2026 $4,982.24
      Annual Percentage Yield Earned this statement period: 0.04%.
      Interest Paid Year To Date: $0.21.
      Deposits and other additions
      05/26/26  Online Banking transfer from CHK 7825 Confirmation# 827559851  3,800.00
      06/16/26  Interest Earned  0.13
      Withdrawals and other subtractions
      Other subtractions
      06/12/26  Online Scheduled Payment to ACCT# 1753 Confirmation# 2113090832  -21.27
    `;
    const savRes = parseExtractedText('bofa_sav.pdf', bofaSavings, false, 'local:pdf.js');
    expect(savRes.accountHint).toMatchObject({
      institution: 'Bank of America',
      type: 'savings',
      endingBalance: 4982.24,
      balanceAsOf: '2026-06-16',
    });
    expect(savRes.transactions[0]).toMatchObject({ bucketId: 'transfers', selected: false });
    expect(savRes.transactions[1]).toMatchObject({ direction: 'credit', amount: 0.13, bucketId: 'income-other', selected: true });
    expect(savRes.transactions[2]).toMatchObject({ bucketId: 'transfers', selected: false });
  });

  it('handles PDF.js double-spaced BofA Deposits headers and Honda Finance Auto EMIs', () => {
    const bofaDoubleSpaced = `
      Bank  of  America  Advantage  Banking
      Statement  Period  10/10/2026  to  11/09/2026
      Deposits  and  other  additions
      10/23/26  Berkshire  Grey  I  Des:Payroll  Id:577077260811kjv  1,416.20
      11/06/26  Berkshire  Grey  I  Des:Payroll  Id:522080270507kjv  1,929.67
      Withdrawals  and  other  subtractions
      11/01/26  AMERICAN  HONDA  FINANCE  AUTO  PMT  -485.00
    `;
    const res = parseExtractedText('bofa_nov.pdf', bofaDoubleSpaced, false, 'local:pdf.js');
    expect(res.transactions).toHaveLength(3);
    expect(res.transactions[0]).toMatchObject({
      direction: 'credit',
      amount: 1416.2,
      bucketId: 'income-salary',
      selected: true,
    });
    expect(res.transactions[1]).toMatchObject({
      direction: 'credit',
      amount: 1929.67,
      bucketId: 'income-salary',
      selected: true,
    });
    expect(res.transactions[2]).toMatchObject({
      direction: 'debit',
      amount: 485,
      bucketId: 'loans-auto',
      selected: true,
    });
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
      05/14/26  ROBINHOOD GOLD CARD PAYMENT  -210.00
      05/15/26  STARBUCKS STORE 1234  -6.25
      Ending balance: $5,675.40
      Investment products provided by Merrill Lynch brokerage and mutual fund units are not FDIC insured.
    `;
    const res = parseExtractedText('eStmt_2026-06-09.pdf', bofaWithRh, false, 'local:pdf.js');
    expect(res.kind).toBe('bofa_statement');
    expect(res.warnings).toHaveLength(0);
    expect(res.transactions).toHaveLength(5);
    expect(res.transactions[0].bucketId).toBe('income-other');
    expect(res.transactions[1]).toMatchObject({ bucketId: 'income-salary', selected: true });
    // Robinhood Brokerage -> investments (auto-selected)
    expect(res.transactions[2]).toMatchObject({ amount: 500, bucketId: 'investments', selected: true });
    // Robinhood Gold Card payment -> transfers (auto-unchecked so card spend isn't double-counted)
    expect(res.transactions[3]).toMatchObject({ amount: 210, bucketId: 'transfers', selected: false });
    expect(res.transactions[4].bucketId).toBe('beverages-coffee');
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
      bucketId: 'beverages-coffee',
    });
    expect(res.transactions[1]).toMatchObject({
      amount: 20,
      bucketId: 'subscriptions',
      isSubscription: true,
    });
    expect(res.transactions[2].direction).toBe('credit');
  });

  it('parses Combined Chase Checking & Savings single PDF into TWO accounts with cross-bank transfers neutral', () => {
    const combinedChase = `
      JPMorgan Chase Bank
      Statement Period 10/14/2026 - 11/12/2026
      CONSOLIDATED BALANCE SUMMARY
      Chase Total Checking  000000727033931  $4,061.30  $2,446.09
      Chase Savings         000005076263997   3,582.14   2,082.16
      CHECKING SUMMARY
      Beginning Balance $4,061.30
      Ending Balance $2,446.09
      TRANSACTION DETAIL
      10/23  Acme Corp Payroll PPD ID: 9111111101  1,500.00  5,561.30
      10/26  10/25 Payment To Chase Card Ending IN 0049  -365.21  5,196.09
      10/29  10/29 Online Realtime Transfer To Bofa Checking 7825 Transaction#:  -2,500.00  2,696.09
      11/12  Online Transfer From Sav ...3997 Transaction#: 31599698828  500.00  3,946.09
      Ending Balance $2,446.09
      SAVINGS SUMMARY
      Beginning Balance $3,582.14
      Ending Balance $2,082.16
      TRANSACTION DETAIL
      10/27  10/27 Online Realtime Transfer To Bofa Checking 7825 Transaction#:  -1,000.00  2,582.14
      11/12  11/12 Online Transfer To Chk ...3931 Transaction#: 31599698828  -500.00  2,082.14
      11/12  Interest Payment  0.02  2,082.16
      Ending Balance $2,082.16
    `;
    const res = parseExtractedText('chase_combined.pdf', combinedChase, false, 'local:pdf.js');
    expect(res.kind).toBe('chase_statement');
    expect(res.kindLabel).toBe('Chase Checking & Savings');
    expect(res.accountHints).toHaveLength(2);
    expect(res.accountHints?.[0]).toMatchObject({
      institution: 'Chase',
      type: 'checking',
      last4: '3931',
      endingBalance: 2446.09,
    });
    expect(res.accountHints?.[1]).toMatchObject({
      institution: 'Chase',
      type: 'savings',
      last4: '3997',
      endingBalance: 2082.16,
    });
    expect(res.transactions).toHaveLength(7);
    // Checking transactions bound to checking account
    expect(res.transactions[0]).toMatchObject({
      direction: 'credit',
      amount: 1500,
      bucketId: 'income-salary',
      selected: true,
      account: 'chase:checking:3931',
    });
    expect(res.transactions[1]).toMatchObject({
      direction: 'debit',
      amount: 365.21,
      bucketId: 'transfers',
      selected: false,
      account: 'chase:checking:3931',
    });
    expect(res.transactions[2]).toMatchObject({
      direction: 'debit',
      amount: 2500,
      bucketId: 'transfers',
      selected: false,
      account: 'chase:checking:3931',
    });
    expect(res.transactions[3]).toMatchObject({
      direction: 'credit',
      amount: 500,
      bucketId: 'transfers',
      selected: false,
      account: 'chase:checking:3931',
    });
    // Savings transactions bound to savings account
    expect(res.transactions[4]).toMatchObject({
      direction: 'debit',
      amount: 1000,
      bucketId: 'transfers',
      selected: false,
      account: 'chase:savings:3997',
    });
    expect(res.transactions[5]).toMatchObject({
      direction: 'debit',
      amount: 500,
      bucketId: 'transfers',
      selected: false,
      account: 'chase:savings:3997',
    });
    expect(res.transactions[6]).toMatchObject({
      direction: 'credit',
      amount: 0.02,
      bucketId: 'income-other',
      selected: true,
      account: 'chase:savings:3997',
    });
  });

  it('parses Chase Sapphire Preferred PDF with whole-dollar Credit Access Line, refunds, hotel credits, and Mobile payments', () => {
    const sapphireText = `
      JPMorgan Chase Bank — Sapphire Preferred
      Account Number: XXXX XXXX XXXX 0049
      New Balance $705.87
      Opening/Closing Date 06/07/26 - 07/06/26
      Credit Access Line $15,300
      ACCOUNT ACTIVITY
      PAYMENTS AND OTHER CREDITS
      06/06  Sixt DG585WVNS Fort Lauderda FL  -849.29
      06/30  ANNUAL HOTEL CREDIT  -100.00
      07/03  Payment Thank You-Mobile  -502.89
      PURCHASE
      06/19  MBTA PAY BY PHONE 617-222-3200 MA  3.00
      06/26  VISIBLE 866-331-3527 CO  25.00
      06/29  CL *Chase Travel TRIPCHRG.COM VA  205.75
      07/01  COMPUTER HISTORY MUSEU WWW.COMPUTERH CA  33.00
      07/02  LYFT *SCHD AIR 07-01 LYFT.COM CA  43.91
      07/02  NATIONAL CAR RENTAL SAN FRANCISCO CA  117.08
      07/02  SPRINGHILL SUITES RENO RENO NV  233.90
      07/01  FAIRFIELD INN MILLBRAE MILLBRAE CA  37.69
      07/05  DEPARTURES @SFO 684 SAN FRANCISCO CA  6.54
    `;
    const res = parseExtractedText('chase_sapphire.pdf', sapphireText, false, 'local:pdf.js');
    expect(res.accountHint).toMatchObject({
      institution: 'Chase',
      type: 'credit_card',
      last4: '0049',
      endingBalance: 705.87,
      creditLimit: 15300,
      statementCloseDay: 6,
    });
    expect(res.transactions).toHaveLength(12);
    // Refunds & hotel credits selected to offset card spend; Payment Thank You-Mobile unchecked transfer
    expect(res.transactions[0]).toMatchObject({ direction: 'credit', amount: 849.29, bucketId: 'transport', selected: true });
    expect(res.transactions[1]).toMatchObject({ direction: 'credit', amount: 100, bucketId: 'travel', selected: true });
    expect(res.transactions[2]).toMatchObject({ direction: 'credit', amount: 502.89, bucketId: 'transfers', selected: false });
    expect(res.transactions[3]).toMatchObject({ amount: 3, bucketId: 'transport' });
    expect(res.transactions[4]).toMatchObject({ amount: 25, bucketId: 'utilities' });
    expect(res.transactions[5]).toMatchObject({ amount: 205.75, bucketId: 'travel' });
    expect(res.transactions[6]).toMatchObject({ amount: 33, bucketId: 'entertainment' });
    expect(res.transactions[7]).toMatchObject({ amount: 43.91, bucketId: 'transport' });
    expect(res.transactions[8]).toMatchObject({ amount: 117.08, bucketId: 'transport' });
    expect(res.transactions[9]).toMatchObject({ amount: 233.9, bucketId: 'travel' });
    expect(res.transactions[10]).toMatchObject({ amount: 37.69, bucketId: 'travel' });
    expect(res.transactions[11]).toMatchObject({ amount: 6.54, bucketId: 'food-dining' });
  });

  it('resolves Dec-Jan year boundary dates accurately on card statements', () => {
    const decJanCard = `
      JPMorgan Chase Bank — Sapphire Preferred
      Opening/Closing Date 12/15/25 - 01/14/26
      ACCOUNT ACTIVITY
      12/28  STARBUCKS RESERVE SEATTLE WA  8.50
      01/04  CHIPOTLE ONLINE  14.20
    `;
    const res = parseExtractedText('chase_jan26.pdf', decJanCard, false, 'local:pdf.js');
    expect(res.transactions[0].date).toBe('2025-12-28');
    expect(res.transactions[1].date).toBe('2026-01-04');
  });

  it('parses Chase Combined PDF with month-name Opening/Closing Date ("October 14, 2026 through November 12, 2026") and Dec-Jan year boundary', () => {
    const chaseMonthRange = `
      JPMorgan Chase Bank, N.A.
      October 14, 2026 through November 12, 2026
      CONSOLIDATED BALANCE SUMMARY
      Chase Total Checking  000000727033931  $3,000.00  $2,500.00
      Chase Savings         000005076263997   2,000.00   2,000.05
      CHECKING SUMMARY
      TRANSACTION DETAIL
      10/20  TRADER JOE S #501 BOSTON MA  -84.50  2,915.50
      11/05  CITY ELECTRIC UTILITY  -115.00  2,800.50
      Ending Balance $2,500.00
      SAVINGS SUMMARY
      TRANSACTION DETAIL
      11/12  Interest Payment  0.05  2,000.05
      Ending Balance $2,000.05
    `;
    const res = parseExtractedText('chase_oct_nov.pdf', chaseMonthRange, false, 'local:pdf.js');
    expect(res.accountHints).toHaveLength(2);
    expect(res.accountHints?.[0].balanceAsOf).toBe('2026-11-12');
    expect(res.accountHints?.[1].balanceAsOf).toBe('2026-11-12');
    expect(res.transactions[0].date).toBe('2026-10-20');
    expect(res.transactions[1].date).toBe('2026-11-05');
    expect(res.transactions[2].date).toBe('2026-11-12');

    const chaseDecJan = `
      JPMorgan Chase Bank, N.A.
      December 14, 2025 through January 13, 2026
      CHECKING SUMMARY
      TRANSACTION DETAIL
      12/22  WHOLE FOODS MARKET  -64.20  1,935.80
      01/04  STARBUCKS COFFEE  -5.75  1,930.05
      Ending Balance $1,930.05
    `;
    const djRes = parseExtractedText('chase_dec_jan.pdf', chaseDecJan, false, 'local:pdf.js');
    expect(djRes.accountHint?.balanceAsOf).toBe('2026-01-13');
    expect(djRes.transactions[0].date).toBe('2025-12-22');
    expect(djRes.transactions[1].date).toBe('2026-01-04');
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
      bucketId: 'food-dining',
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
      bucketId: 'beverages-coffee',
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
      bucketId: 'food-delivery',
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
      bucketId: 'beverages-coffee',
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

describe('Robinhood Gold Card & Generic CSV Statement Parsers', () => {
  it('parses Robinhood Gold Card CSV: skips Declined, leaves Payments as neutral Transfers, splits Fuel vs Wholesale, and preserves identical hash from Pending to Posted', () => {
    const rhCsv = [
      'Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description',
      '2026-12-25,"1:52 PM","Jane Doe",10.48,31,,Pending,Purchase,"Db Mart Quincy",',
      '2026-12-23,"7:22 PM","Jane Doe",27.79,83,3239.97,Posted,Purchase,"BJ\'s Wholesale Club","BJ\'S FUEL #9353 QUINCY MA"',
      '2026-12-23,"6:14 PM","Jane Doe",112.69,338,3212.18,Posted,Purchase,"BJ\'s Wholesale Club","BJS WHOLESALE #0353 QUINCY MA"',
      '2026-12-20,"10:33 PM","Jane Doe",2.40,7,2905.79,Posted,Purchase,MBTA-550056829728-7022,"MBTA-550056829728 BOSTON MA"',
      '2026-12-20,"5:51 PM","Jane Doe",2.40,7,2887.97,Posted,Purchase,MBTA-550056829728-7022,"MBTA-550056829728 BOSTON MA"',
      '2026-12-18,"9:49 PM","Jane Doe",-1781.02,0,2882.63,Posted,Payment,Payment,"PAYMENT - THANK YOU"',
      '2026-12-13,"3:00 PM","Jane Doe",-9.99,-30,4601.52,Posted,Refund,"Refund: DashPass","DD *DOORDASHDASHPASS SAN FRANCISCOCA"',
      '2026-12-02,"3:07 PM","Jane Doe",1406.17,4219,4362.92,Posted,Purchase,Apple,"APPLE.COM/US 800-676-2775 CA"',
      '2026-12-02,"3:07 PM","Jane Doe",1406.17,0,,Declined,Purchase,Apple,',
      '2026-11-23,"3:00 PM","Jane Doe",-200.00,-600,2555.30,Posted,Other,"Credit for Dispute",ADJUSTMENT-PURCHASES',
      '2026-09-08,"11:51 PM","Jane Doe",5.30,16,2406.58,Posted,Purchase,PRO,"PRO WWW.PERPLEXITCA"',
      '2026-08-12,"8:16 PM","Jane Doe",9.99,30,2280.15,Posted,Purchase,Uber,"UBER *ONE MEMBERSHIP UBER.COM/BILLCA"',
      '2026-03-24,"12:30 AM","Jane Doe",50.00,0,4789.96,Posted,Fee,"Gold Annual Subscription","GOLD ANNUAL SUBSCRIPTIO"',
    ].join('\n');

    const res = parseExtractedText('robinhood_gold_2026.csv', rhCsv, false, 'local:csv');
    expect(res.kind).toBe('robinhood_card_csv');
    expect(res.kindLabel).toBe('Robinhood Gold Card');
    expect(res.warnings).toHaveLength(0);
    expect(res.accountHint).toMatchObject({
      institution: 'Robinhood',
      suggestedName: 'Robinhood Gold Card',
      type: 'credit_card',
      currency: 'USD',
      endingBalance: 3239.97,
      balanceAsOf: '2026-12-23',
    });

    // 13 rows minus 1 Declined = 12 drafts
    expect(res.transactions).toHaveLength(12);
    expect(res.transactions[0]).toMatchObject({
      merchant: 'Db Mart Quincy',
      bucketId: 'groceries',
      status: 'pending',
      selected: true,
    });
    // BJ's Fuel -> transport, BJ's Wholesale -> groceries
    expect(res.transactions[1]).toMatchObject({ merchant: "BJ's Fuel", bucketId: 'transport' });
    expect(res.transactions[2]).toMatchObject({ merchant: "BJ's Wholesale Club", bucketId: 'groceries' });
    // Two identical $2.40 MBTA rides on same day get distinct occurrence hashes
    expect(res.transactions[3].importedHash).not.toBe(res.transactions[4].importedHash);
    // Card bill payment -> transfers, unchecked
    expect(res.transactions[5]).toMatchObject({ direction: 'credit', bucketId: 'transfers', selected: false });
    // Refund -> credit in subscriptions, selected so it offsets spend
    expect(res.transactions[6]).toMatchObject({ direction: 'credit', bucketId: 'subscriptions', selected: true });
    // Apple hardware -> shopping (and Declined row excluded!)
    expect(res.transactions[7]).toMatchObject({ merchant: 'Apple', amount: 1406.17, bucketId: 'shopping', selected: true });
    // Dispute credit -> credit in other, selected so card refund logic offsets spend
    expect(res.transactions[8]).toMatchObject({ direction: 'credit', amount: 200, bucketId: 'other', selected: true });
    // PRO WWW.PERPLEXITCA -> normalized to Perplexity AI / subscriptions
    expect(res.transactions[9]).toMatchObject({ merchant: 'Perplexity AI', bucketId: 'subscriptions', isSubscription: true });
    // UBER *ONE MEMBERSHIP -> subscriptions (not transport!)
    expect(res.transactions[10]).toMatchObject({ bucketId: 'subscriptions', isSubscription: true });
    // Gold Annual Subscription fee -> subscriptions
    expect(res.transactions[11]).toMatchObject({ amount: 50, bucketId: 'subscriptions', isSubscription: true });

    // Re-uploading the exact Pending transaction once it becomes Posted must produce the EXACT same hash!
    const postedCsv = [
      'Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description',
      '2026-12-25,"1:52 PM","Jane Doe",10.48,31,3250.45,Posted,Purchase,"Db Mart Quincy","DB MART QUINCY QUINCY MA"',
    ].join('\n');
    const postedRes = parseExtractedText('robinhood_jan.csv', postedCsv, false, 'local:csv');
    expect(postedRes.transactions[0].importedHash).toBe(res.transactions[0].importedHash);
  });

  it('parses Chase Credit Card CSV exports (negative purchases, positive returns, neutral payments)', () => {
    const chaseCardCsv = [
      'Transaction Date,Post Date,Description,Category,Type,Amount,Memo',
      '10/02/2026,10/03/2026,PHILZ COFFEE PALO ALTO CA,Food & Drink,Sale,-6.75,',
      '10/04/2026,10/05/2026,LOCAL CORNER BISTRO,Food & Drink,Sale,-45.20,Team lunch',
      '10/06/2026,10/07/2026,AMAZON MKTPL*8A91B,Shopping,Return,34.50,',
      '10/09/2026,10/09/2026,Payment Thank You - Web,,Payment,500.00,',
    ].join('\n');

    const res = parseExtractedText(
      'Chase0049_Activity20261001_20261031.CSV',
      chaseCardCsv,
      false,
      'local:csv',
    );
    expect(res.kind).toBe('generic_csv_statement');
    expect(res.accountHint).toMatchObject({
      institution: 'Chase',
      type: 'credit_card',
      last4: '0049',
      currency: 'USD',
      fingerprint: 'chase:credit_card:0049',
    });
    expect(res.transactions).toHaveLength(4);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-02',
      direction: 'debit',
      amount: 6.75,
      bucketId: 'beverages-coffee',
      selected: true,
    });
    expect(res.transactions[1]).toMatchObject({
      date: '2026-10-04',
      direction: 'debit',
      amount: 45.2,
      bucketId: 'food-dining',
      selected: true,
    });
    expect(res.transactions[1].note).toContain('Team lunch');
    expect(res.transactions[2]).toMatchObject({
      date: '2026-10-06',
      direction: 'credit',
      amount: 34.5,
      bucketId: 'shopping',
      selected: true,
    });
    expect(res.transactions[3]).toMatchObject({
      date: '2026-10-09',
      direction: 'credit',
      amount: 500,
      bucketId: 'transfers',
      selected: false,
    });
  });

  it('parses Chase Checking CSV exports without confusing Details column for merchant', () => {
    const chaseCheckingCsv = [
      'Details,Posting Date,Description,Amount,Type,Balance,Check or Slip #',
      'CREDIT,10/23/2026,"ACME CORP PAYROLL PPD ID: 9111111101",2500.00,ACH_CREDIT,6561.30,',
      'DEBIT,10/24/2026,"TRADER JOE S #501 BOSTON MA",-84.50,DEBIT_CARD,6476.80,',
      'DEBIT,10/26/2026,"Payment To Chase Card Ending IN 0049",-365.21,LOAN_PMT,6111.59,',
      'DEBIT,10/28/2026,"Online Transfer To Sav ...3997",-500.00,ACCT_XFER,5611.59,',
    ].join('\n');

    const res = parseExtractedText(
      'Chase3931_Activity_20261031.CSV',
      chaseCheckingCsv,
      false,
      'local:csv',
      [],
      { treatChasePaymentsAsTransfer: true },
    );
    expect(res.kind).toBe('generic_csv_statement');
    expect(res.accountHint).toMatchObject({
      institution: 'Chase',
      type: 'checking',
      last4: '3931',
      currency: 'USD',
      endingBalance: 5611.59,
      balanceAsOf: '2026-10-28',
    });
    expect(res.transactions).toHaveLength(4);
    expect(res.transactions[0]).toMatchObject({
      date: '2026-10-23',
      direction: 'credit',
      amount: 2500,
      bucketId: 'income-salary',
      selected: true,
    });
    expect(res.transactions[0].merchant.toLowerCase()).not.toBe('credit');
    expect(res.transactions[1]).toMatchObject({
      date: '2026-10-24',
      direction: 'debit',
      amount: 84.5,
      bucketId: 'groceries',
      selected: true,
    });
    expect(res.transactions[1].merchant.toLowerCase()).toContain('trader joe');
    expect(res.transactions[2]).toMatchObject({
      direction: 'debit',
      amount: 365.21,
      bucketId: 'transfers',
      selected: false,
    });
    expect(res.transactions[3]).toMatchObject({
      direction: 'debit',
      amount: 500,
      bucketId: 'transfers',
      selected: false,
    });
  });

  it('parses BofA Checking & Savings CSVs past summary preamble, skips Beginning balance, and handles quoted comma amounts', () => {
    const bofaCheckingCsv = [
      'Description,,Summary Amt.',
      'Beginning balance as of 05/09/2026,,"4,200.00"',
      'Total credits,,"1,931.65"',
      'Total debits,,"-4,002.83"',
      'Ending balance as of 06/09/2026,,"2,128.82"',
      '',
      'Date,Description,Amount,Running Bal.',
      '05/09/2026,Beginning balance as of 05/09/2026,,"4,200.00"',
      '05/12/2026,"PMNT SENT 0511 RH BROKERAGE DEPOSIT ROBINHOOD.COMCA","-500.00","3,700.00"',
      '05/22/2026,"BERKSHIRE GREY I DES:PAYROLL ID:659078462116KJV","1,931.65","5,631.65"',
      '05/26/2026,"Online Banking transfer to SAV 7854 Confirmation# 827559851","-1,902.83","3,728.82"',
      '06/05/2026,"Zelle payment to Osayd Conf# wpcnbutd8","-1,600.00","2,128.82"',
    ].join('\n');

    // Even with a generic filename like stmt.csv, BofA header + preamble signature detects BofA Checking
    const chkRes = parseExtractedText('stmt.csv', bofaCheckingCsv, false, 'local:csv');
    expect(chkRes.accountHint).toMatchObject({
      institution: 'Bank of America',
      suggestedName: 'BofA Checking',
      type: 'checking',
      currency: 'USD',
      endingBalance: 2128.82,
      balanceAsOf: '2026-06-09',
    });
    // Beginning balance row skipped -> 4 real transactions
    expect(chkRes.transactions).toHaveLength(4);
    expect(chkRes.transactions[0]).toMatchObject({
      date: '2026-05-12',
      amount: 500,
      direction: 'debit',
      bucketId: 'investments',
      selected: true,
    });
    expect(chkRes.transactions[1]).toMatchObject({
      date: '2026-05-22',
      amount: 1931.65,
      direction: 'credit',
      bucketId: 'income-salary',
      selected: true,
    });
    expect(chkRes.transactions[2]).toMatchObject({
      date: '2026-05-26',
      amount: 1902.83,
      direction: 'debit',
      bucketId: 'transfers',
      selected: false,
    });
    expect(chkRes.transactions[3]).toMatchObject({
      date: '2026-06-05',
      amount: 1600,
      direction: 'debit',
      bucketId: 'other',
      selected: true,
    });

    // BofA Savings CSV with generic filename should resolve as BofA Savings
    const bofaSavingsCsv = [
      'Description,,Summary Amt.',
      'Beginning balance as of 05/16/2026,,"1,203.38"',
      'Total credits,,"3,800.13"',
      'Total debits,,"-21.27"',
      'Ending balance as of 06/16/2026,,"4,982.24"',
      '',
      'Date,Description,Amount,Running Bal.',
      '05/16/2026,Beginning balance as of 05/16/2026,,"1,203.38"',
      '05/26/2026,"Online Banking transfer from CHK 7825 Confirmation# 827559851","3,800.00","5,003.38"',
      '06/12/2026,"Online Scheduled Payment to ACCT# 1753 Confirmation# 2113090832","-21.27","4,982.11"',
      '06/16/2026,"Interest Earned","0.13","4,982.24"',
    ].join('\n');

    const savRes = parseExtractedText('stmt.csv', bofaSavingsCsv, false, 'local:csv');
    expect(savRes.accountHint).toMatchObject({
      institution: 'Bank of America',
      suggestedName: 'BofA Savings',
      type: 'savings',
      endingBalance: 4982.24,
      balanceAsOf: '2026-06-16',
    });
    expect(savRes.transactions).toHaveLength(3);
    expect(savRes.transactions[0]).toMatchObject({ amount: 3800, bucketId: 'transfers', selected: false });
    expect(savRes.transactions[1]).toMatchObject({ amount: 21.27, bucketId: 'transfers', selected: false });
    expect(savRes.transactions[2]).toMatchObject({ amount: 0.13, direction: 'credit', bucketId: 'income-other', selected: true });
  });

  it('detects BofA Savings PDF as savings even when page disclosures mention checking or transfer from CHK', () => {
    const bofaSavingsPdf = `
      Bank of America
      Account number: 4650 1234 7854
      for May 16, 2026 to June 16, 2026
      Account summary
      Beginning balance on May 16, 2026 $1,203.38
      Deposits and other additions 3,800.13
      ATM and debit card subtractions -0.00
      Other subtractions -21.27
      Service fees -0.00
      Ending balance on June 16, 2026 $4,982.24
      Annual Percentage Yield Earned this statement period: 0.04%.
      Interest Paid Year To Date: $0.21.

      Deposits and other additions
      05/26/26  Online Banking transfer from CHK 7825 Confirmation# 827559851  3,800.00
      06/16/26  Interest Earned  0.13
      Withdrawals and other subtractions
      06/12/26  Online Scheduled Payment to ACCT# 1753 Confirmation# 2113090832  -21.27
      Disclosure: Link your Advantage Savings with an eligible Bank of America checking account to waive monthly maintenance fees.
    `;
    const res = parseExtractedText('eStmt_savings_2026-06-16.pdf', bofaSavingsPdf, false, 'local:pdf.js');
    expect(res.kind).toBe('bofa_statement');
    expect(res.accountHint).toMatchObject({
      institution: 'Bank of America',
      suggestedName: 'BofA Savings ···7854',
      type: 'savings',
      last4: '7854',
      endingBalance: 4982.24,
    });
    expect(res.transactions).toHaveLength(3);
  });

  it('detects BofA Credit Card PDF as credit_card ···1753 (never Checking ···4400) even when footer disclosures mention checking or savings account', () => {
    const bofaCardPdf = `
      Bank of America
      Account# 4400 1234 5678 1753
      Account Summary/Payment Information
      Previous Balance $21.27
      Payments and Other Credits -$171.27
      Purchases and Adjustments $206.49
      New Balance Total $56.49
      Total Credit Line $10,000.00
      Total Minimum Payment Due $35.00
      Statement Closing Date 06/17/2026

      Purchases and Adjustments
      06/02  06/03  STARBUCKS STORE 9921  4401  1753  6.49
      AutoPay Disclosure: You may set up automatic payments from your Bank of America checking or savings account.
    `;
    const res = parseExtractedText('eStmt_card_2026-06-17.pdf', bofaCardPdf, false, 'local:pdf.js');
    expect(res.kind).toBe('bofa_statement');
    expect(res.accountHint).toMatchObject({
      institution: 'Bank of America',
      suggestedName: 'BofA Credit Card ···1753',
      type: 'credit_card',
      last4: '1753',
      endingBalance: 56.49,
      creditLimit: 10000,
    });
  });

  it('extracts last4=7825 from spaced BofA Checking Account number 4660 1234 7825 (never 4660 or transfer ACCT# 1753)', () => {
    const bofaChkPdf = `
      Bank of America
      Your Adv SafeBalance Banking
      Account number: 4660 1234 7825
      for May 9, 2026 to June 9, 2026
      Account summary
      Beginning balance on May 9, 2026 $4,343.66
      Ending balance on June 9, 2026 $2,128.82
      Withdrawals and other subtractions
      05/26/26  Online Banking transfer to SAV 7854 Confirmation# 827559851  -3,800.00
      06/05/26  Online Scheduled Payment to ACCT# 1753 Confirmation# 999111222  -21.27
    `;
    const res = parseExtractedText('eStmt_chk_2026-06-09.pdf', bofaChkPdf, false, 'local:pdf.js');
    expect(res.accountHint).toMatchObject({
      institution: 'Bank of America',
      suggestedName: 'BofA Checking ···7825',
      type: 'checking',
      last4: '7825',
      endingBalance: 2128.82,
    });
  });
});
