import { describe, expect, it } from 'vitest';
import { reconstructVisualRowsFromBlocks } from './extractors';
import { parseExtractedText } from './pipeline';
import {
  detectPortfolioLotCsv,
  inferPortfolioAssetClass,
  isLikelyPortfolioLotTable,
  parsePortfolioLotDate,
  parsePortfolioLotText,
} from './portfolioSheetParser';

const DETAILED_PORTFOLIO_OCR = [
  'Detailed Portfolio',
  'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price Per Stock % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
  '1 4 Feb 2026 AAPL Apple Inc. $ 210.00 $ 420.00 2.0000 $ 225.00 7.14% $ 450.00 $ 30.00 85.50 ₹ 35,910.00',
  '2 18 Mar 2026 SPUS SP Funds S&P 500 Sharia Industry Exclusions ETF $ 42.50 $ 1200.00 28.2353 $ 40.00 -5.88% $ 1,129.41 -$ 70.59 86.20 ₹ 1,03,440.00',
  '3 29 Apr 2026 VGT Vanguard Information Technology ETF $ 600.00 $ 300.00 0.5000 $ 630.00 5.00% $ 315.00 $ 15.00 87.00 ₹ 26,100.00',
  'Portfolio $ 1,920.00 $ 1,894.41 -$ 25.59 ₹ 1,65,450.00',
].join('\n');

const ALT_ORDER_TABLE = [
  'Date | Ticker | Shares | Buy Price | Total Cost',
  '2026-05-12 | MSFT | 1.5000 | $400.00 | $600.00',
  '2026-06-09 | GOOGL | 3 | $180.00 | $540.00',
].join('\n');

const HEADERLESS_CROPPED_OCR = [
  '1 4 Feb 2026 AAPL Apple Inc. 210.00 420.00 2.0000',
  '2 18 Mar 2026 VGT Vanguard Tech ETF 600.00 300.00 0.5000',
].join('\n');

const OCR_GLITCH_TABLE = [
  'Detailed Portfolio',
  'SNo. Date Symbol Name Price (Avg) Price Paid Shares',
  '1 12 May 2026 ACME Acme Holdings $ 50.00 $ 500.00 3.0000',
].join('\n');

const CUSTOM_PORTFOLIO_CSV = [
  'My Personal Stock Log - Exported 2026',
  'Purchase Date,Symbol,Company,Shares,Avg Price,Price Paid,USD-INR Rate,Price Paid (INR)',
  '4 Feb 2026,AAPL,Apple Inc.,2.0000,$210.00,$420.00,85.50,"₹35,910.00"',
  '18 Mar 2026,SPUS,SP Funds S&P 500 Sharia ETF,28.2353,$42.50,$1200.00,86.20,"₹1,03,440.00"',
  'Total,,,,,"$1,620.00",,"₹1,39,350.00"',
].join('\n');

describe('Personal Portfolio Lot Sheet Parser', () => {
  it('parses Detailed Portfolio OCR text with Indian INR grouping, uncomma-separated integers, ETFs, and footer stripping', () => {
    const res = parseExtractedText('detailed_portfolio.png', DETAILED_PORTFOLIO_OCR, true, 'local:tesseract');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.transactions).toHaveLength(0);
    expect(res.accountHint?.institution).toBe('Personal Portfolio');
    expect(res.accountHint?.type).toBe('brokerage');
    expect(res.investmentActivities).toHaveLength(3);

    const [aapl, spus, vgt] = res.investmentActivities!;
    expect(aapl).toMatchObject({
      date: '2026-02-04',
      kind: 'buy',
      ticker: 'AAPL',
      quantity: 2,
      price: 210,
      amount: -420,
      currency: 'USD',
      broker: 'Personal Portfolio',
      assetClass: 'equity',
      fxRate: 85.5,
      costInr: 35910,
    });
    expect(aapl.needsReviewNote).toBeUndefined();

    expect(spus).toMatchObject({
      date: '2026-03-18',
      kind: 'buy',
      ticker: 'SPUS',
      quantity: 28.2353,
      price: 42.5,
      amount: -1200,
      currency: 'USD',
      broker: 'Personal Portfolio',
      assetClass: 'etf',
      fxRate: 86.2,
      costInr: 103440,
    });
    expect(spus.needsReviewNote).toBeUndefined();

    expect(vgt).toMatchObject({
      date: '2026-04-29',
      kind: 'buy',
      ticker: 'VGT',
      quantity: 0.5,
      price: 600,
      amount: -300,
      currency: 'USD',
      broker: 'Personal Portfolio',
      assetClass: 'etf',
      fxRate: 87,
      costInr: 26100,
    });
    expect(vgt.needsReviewNote).toBeUndefined();
    expect(res.warnings).toHaveLength(0);
  });

  it('parses alternative column order (Date | Ticker | Shares | Buy Price | Total Cost) without SNo or INR columns', () => {
    const res = parseExtractedText('trades.pdf', ALT_ORDER_TABLE, false, 'local:pdfjs');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(2);

    const [msft, googl] = res.investmentActivities!;
    expect(msft).toMatchObject({
      date: '2026-05-12',
      kind: 'buy',
      ticker: 'MSFT',
      quantity: 1.5,
      price: 400,
      amount: -600,
      currency: 'USD',
      broker: 'Personal Portfolio',
    });
    expect(msft.fxRate).toBeUndefined();
    expect(msft.costInr).toBeUndefined();

    expect(googl).toMatchObject({
      date: '2026-06-09',
      kind: 'buy',
      ticker: 'GOOGL',
      quantity: 3,
      price: 180,
      amount: -540,
      currency: 'USD',
    });
  });

  it('detects and parses cropped headerless screenshots via math-verified rows', () => {
    expect(isLikelyPortfolioLotTable(HEADERLESS_CROPPED_OCR)).toBe(true);
    const res = parseExtractedText('crop.png', HEADERLESS_CROPPED_OCR, true, 'local:tesseract');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(2);
    expect(res.investmentActivities![0].ticker).toBe('AAPL');
    expect(res.investmentActivities![0].needsReviewNote).toBeUndefined();
    expect(res.investmentActivities![1].ticker).toBe('VGT');
    expect(res.investmentActivities![1].needsReviewNote).toBeUndefined();
  });

  it('flags OCR digit mismatches with needsReviewNote and warning', () => {
    const res = parseExtractedText('blurry.png', OCR_GLITCH_TABLE, true, 'local:tesseract');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    const row = res.investmentActivities![0];
    expect(row.ticker).toBe('ACME');
    expect(row.price).toBe(50);
    expect(row.amount).toBe(-500);
    expect(row.quantity).toBe(3);
    expect(row.needsReviewNote).toMatch(/verify ocr numbers/i);
    expect(res.warnings.length).toBeGreaterThan(0);
    expect(res.warnings[0]).toMatch(/uncertain ocr digits/i);
  });

  it('parses custom portfolio CSV exports with title preamble and no Action column', () => {
    const res = parseExtractedText('my_sheet.csv', CUSTOM_PORTFOLIO_CSV, false, 'local:csv');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.transactions).toHaveLength(0);
    expect(res.accountHint?.institution).toBe('Personal Portfolio');
    expect(res.investmentActivities).toHaveLength(2);

    const [aapl, spus] = res.investmentActivities!;
    expect(aapl).toMatchObject({
      date: '2026-02-04',
      ticker: 'AAPL',
      quantity: 2,
      price: 210,
      amount: -420,
      fxRate: 85.5,
      costInr: 35910,
      assetClass: 'equity',
    });
    expect(spus).toMatchObject({
      date: '2026-03-18',
      ticker: 'SPUS',
      quantity: 28.2353,
      price: 42.5,
      amount: -1200,
      fxRate: 86.2,
      costInr: 103440,
      assetClass: 'etf',
    });
  });

  it('parses common dates and classifies ETFs additively', () => {
    expect(parsePortfolioLotDate('4 Feb 2026')).toBe('2026-02-04');
    expect(parsePortfolioLotDate('07/10/2026', true)).toBe('2026-10-07');
    expect(parsePortfolioLotDate('07/10/2026', false)).toBe('2026-07-10');
    expect(inferPortfolioAssetClass('SPUS', 'SP Funds S&P 500 Sharia')).toBe('etf');
    expect(inferPortfolioAssetClass('HLAL', 'Wahed FTSE USA Shariah')).toBe('etf');
    expect(inferPortfolioAssetClass('UMMA', 'Wahed Dow Jones Islamic')).toBe('etf');
    expect(inferPortfolioAssetClass('VGT', 'Vanguard Information Tech')).toBe('etf');
    expect(inferPortfolioAssetClass('AAPL', 'Apple Inc.')).toBe('equity');
  });

  it('strictly refuses to match BofA, Chase, ICICI, Robinhood Gold Card, and Robinhood Brokerage documents', () => {
    const bofaChecking = [
      'Bank of America Adv SafeBalance Banking',
      'Beginning balance on January 1, 2026 $1,500.00',
      'Deposits and other additions $2,000.00',
      'Withdrawals and other subtractions -$350.00',
      'Ending balance on January 31, 2026 $3,150.00',
      '01/10/26 AAPL STORE PURCHASE 200.00 400.00 2.00',
    ].join('\n');
    expect(isLikelyPortfolioLotTable(bofaChecking)).toBe(false);

    const chaseCombined = [
      'Chase Total Checking',
      'CHECKING SUMMARY',
      'Beginning Balance $5,000.00',
      'Ending Balance $4,800.00',
      '01/15 AAPL 100.00 200.00 2.00',
    ].join('\n');
    expect(isLikelyPortfolioLotTable(chaseCombined)).toBe(false);

    const iciciStatement = [
      'ICICI Bank Detailed Statement',
      'Transaction Date Value Date Transaction Remarks Withdrawal Amount Deposit Amount Balance (INR)',
      '04/02/2026 04/02/2026 UPI/DR/123456789012/Grocery/shop@okicici 500.00 0.00 10000.00',
    ].join('\n');
    expect(isLikelyPortfolioLotTable(iciciStatement)).toBe(false);

    // CSV header guards
    expect(
      detectPortfolioLotCsv(['Date', 'Time', 'Cardholder', 'Amount', 'Points', 'Balance', 'Status', 'Type', 'Merchant', 'Description']),
    ).toBe(false);

    const rhGoldCsv = [
      'Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description',
      '2026-02-04,"1:00 PM","Sample User",25.00,75,100.00,Posted,Purchase,"Cafe","CAFE BOSTON MA"',
    ].join('\n');
    expect(parseExtractedText('rh_gold.csv', rhGoldCsv, false, 'local:csv').kind).toBe('robinhood_card_csv');

    const rhBrokerageCsv = [
      '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
      '"2/4/2026","2/4/2026","2/4/2026","VOO","Vanguard S&P 500 ETF","Buy","1","$500.00","($500.00)"',
    ].join('\n');
    expect(parseExtractedText('rh_brok.csv', rhBrokerageCsv, false, 'local:csv').kind).toBe('robinhood_brokerage_csv');
  });

  it('recovers OCR-dropped decimal in Avg Price without swapping shares or stealing Current Price', () => {
    const ocrText = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      '1 12 May 2026 SPUS SP Funds S&P 500 Sharia ETF $ 4450 § 100.00 2.2472 $ 43.80 -1.57% $ 98.43 -$1.57 $ 86.20 X 8,620.00',
    ].join('\n');

    const res = parseExtractedText('dropped_px.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    const row = res.investmentActivities![0];
    expect(row).toMatchObject({
      date: '2026-05-12',
      ticker: 'SPUS',
      price: 44.5,
      amount: -100,
      quantity: 2.2472,
      fxRate: 86.2,
      costInr: 8620,
      assetClass: 'etf',
    });
    expect(row.needsReviewNote).toBeUndefined();
  });

  it('recovers OCR-dropped decimal in USD-INR FX rate', () => {
    const ocrText = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      '1 18 Mar 2026 ACME Acme Corp $ 100.00 $ 200.00 2.0000 $ 105.00 5.00% $ 210.00 $10.00 $§ 8625 X 17,250.00',
    ].join('\n');

    const res = parseExtractedText('dropped_fx.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    expect(res.investmentActivities![0]).toMatchObject({
      ticker: 'ACME',
      price: 100,
      amount: -200,
      quantity: 2,
      fxRate: 86.25,
      costInr: 17250,
    });
  });

  it('computes costInr from trailing FX rate when OCR misreads the trailing INR column', () => {
    const ocrText = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      '1 9 Jun 2026 MSFT Microsoft Corp $ 250.00 $ 250.00 1.0000 $ 260.00 4.00% $ 260.00 $10.00 $ 86.40 X 28,600.00',
    ].join('\n');

    const res = parseExtractedText('inr_typo.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    expect(res.investmentActivities![0]).toMatchObject({
      ticker: 'MSFT',
      price: 250,
      amount: -250,
      quantity: 1,
      fxRate: 86.4,
      costInr: 21600,
    });
  });

  it('never falls through a blurry Detailed Portfolio header to Apple Pay / payment screenshot parsing', () => {
    const garbledOcr = [
      'Detailed Portfolio',
      'SNo Date Symbol Name Price Paid',
      'Total Paid $213.00',
    ].join('\n');

    const res = parseExtractedText('blurry_pf.png', garbledOcr, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.transactions).toHaveLength(0);
    expect(res.investmentActivities).toEqual([]);
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it('recomputes exact avg price from paid/shares when OCR drops Price (Avg) and leaves Current Price', () => {
    const ocrText = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      '1 12 May 2026 SPUS SP Funds S&P 500 Sharia ETF $ 100.00 2.2472 $ 43.80 -1.57% $ 98.43 -$1.57 $ 86.20 X 8,620.00',
    ].join('\n');

    const res = parseExtractedText('dropped_avg_col.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    const row = res.investmentActivities![0];
    expect(row).toMatchObject({
      date: '2026-05-12',
      ticker: 'SPUS',
      amount: -100,
      quantity: 2.2472,
      price: 44.4998,
      fxRate: 86.2,
      costInr: 8620,
    });
    expect(row.price).not.toBe(43.8);
    expect(row.needsReviewNote).toBeUndefined();
  });

  it('stitches fragmented multi-block OCR word boxes back into intact horizontal table rows', () => {
    const stitched = reconstructVisualRowsFromBlocks([
      {
        paragraphs: [
          {
            lines: [
              {
                words: [
                  { text: '1', bbox: { x0: 10, y0: 40, x1: 20, y1: 54 } },
                  { text: '4', bbox: { x0: 40, y0: 40, x1: 50, y1: 54 } },
                  { text: 'Feb', bbox: { x0: 54, y0: 40, x1: 80, y1: 54 } },
                  { text: '2026', bbox: { x0: 84, y0: 40, x1: 118, y1: 54 } },
                  { text: 'AAPL', bbox: { x0: 130, y0: 40, x1: 170, y1: 54 } },
                ],
              },
            ],
          },
        ],
      },
      {
        paragraphs: [
          {
            lines: [
              {
                words: [
                  { text: '$200.00', bbox: { x0: 250, y0: 41, x1: 300, y1: 55 } },
                  { text: '$400.00', bbox: { x0: 320, y0: 41, x1: 370, y1: 55 } },
                  { text: '2.0000', bbox: { x0: 390, y0: 41, x1: 435, y1: 55 } },
                ],
              },
              {
                words: [
                  { text: '2', bbox: { x0: 10, y0: 80, x1: 20, y1: 94 } },
                  { text: 'MSFT', bbox: { x0: 130, y0: 80, x1: 170, y1: 94 } },
                  { text: '$300.00', bbox: { x0: 250, y0: 81, x1: 300, y1: 95 } },
                ],
              },
            ],
          },
        ],
      },
    ]);

    expect(stitched).toBe(
      [
        '1  4 Feb 2026 AAPL  $200.00  $400.00  2.0000',
        '2  MSFT  $300.00',
      ].join('\n'),
    );
  });

  it('parses longer NSE/BSE ticker symbols such as BAJFINANCE.NS and TATAMOTORS.NS', () => {
    const text = [
      'Date  Symbol  Name  Price (Avg)  Price Paid  Shares',
      '05 Mar 2026  BAJFINANCE.NS  Bajaj Finance  ₹6,800.00  ₹13,600.00  2',
      '06 Mar 2026  TATAMOTORS.NS  Tata Motors  ₹950.00  ₹9,500.00  10',
    ].join('\n');

    const res = parsePortfolioLotText('india-lots.png', text);
    expect(res.activities).toHaveLength(2);
    expect(res.activities.map((a) => a.ticker)).toEqual(['BAJFINANCE.NS', 'TATAMOTORS.NS']);
    expect(res.activities[0].currency).toBe('INR');
    expect(res.activities[0].amount).toBe(-13600);
    expect(res.activities[1].quantity).toBe(10);
  });

  it('recovers fxRate and computes costInr when trailing Price Paid (INR) cell is obscured by OCR', () => {
    const ocrText = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      '1 18 Apr 2026 ACME Acme Holdings Corp $ 200.00 $ 400.00 2.0000 $ 210.00 5.00% $ 420.00 $ 20.00 $ 86.50',
    ].join('\n');

    const res = parseExtractedText('clipped_inr.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    const row = res.investmentActivities![0];
    expect(row).toMatchObject({
      date: '2026-04-18',
      ticker: 'ACME',
      amount: -400,
      quantity: 2,
      price: 200,
      fxRate: 86.5,
      costInr: 34600,
    });
    expect(row.needsReviewNote).toBeUndefined();
  });

  it('does not treat a stock price in a non-INR table as an FX rate', () => {
    const ocrText = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price % Change Portfolio Price',
      '1 18 Apr 2026 BETA Beta Corp $ 100.00 $ 200.00 2.0000 $ 95.00 -5.00% $ 190.00',
    ].join('\n');

    const res = parseExtractedText('no_inr_cols.png', ocrText, true, 'local:tesseract.js');
    expect(res.kind).toBe('portfolio_lot_sheet');
    expect(res.investmentActivities).toHaveLength(1);
    const row = res.investmentActivities![0];
    expect(row.fxRate).toBeUndefined();
    expect(row.costInr).toBeUndefined();
  });
});
