import { describe, expect, it } from 'vitest';
import { buildInvestmentActivityHash } from '../parsers/brokerageCsvParser';
import { parseExtractedText } from '../parsers/pipeline';
import type { InvestmentActivity, InvestmentHolding } from '../types';
import {
  canonicalHoldingKey,
  classifyIncomingInvestmentActivities,
  deduplicateHoldings,
  deduplicateInvestmentActivities,
  normalizeInvestmentActivityHash,
} from './dedup';
import { normalizeVaultData } from './normalize';

const RH_JAN_OCT_CSV = [
  '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
  '"1/2/2025","1/2/2025","1/2/2025","","ACH Deposit","ACH","","","$2,000.00"',
  // Two legitimate identical same-day buys of VOO!
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF\nCUSIP: 000000000","Buy","1.0","$500.00","($500.00)"',
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF\nCUSIP: 000000000","Buy","1.0","$500.00","($500.00)"',
  // Fractional buy
  '"5/15/2025","5/15/2025","5/15/2025","AAPL","Apple Inc.","Buy","0.123456","$200.00","($24.69)"',
  // Dividend + tax
  '"6/30/2025","6/30/2025","6/30/2025","VOO","Cash Div: 2 shares","CDIV","","","$3.50"',
  '"6/30/2025","6/30/2025","6/30/2025","VOO","Foreign Tax Withheld","NRAT","","","($0.50)"',
  // Two legitimate same-day identical sells of AAPL
  '"9/05/2025","9/05/2025","9/05/2025","AAPL","Apple Inc.","Sell","0.5","$230.00","$115.00"',
  '"9/05/2025","9/05/2025","9/05/2025","AAPL","Apple Inc.","Sell","0.5","$230.00","$115.00"',
  '"10/01/2025","10/01/2025","10/01/2025","","Gold Subscription Fee","GOLD","","","($5.00)"',
].join('\n');

const RH_MAR_DEC_CSV = [
  '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
  // Reverse-chronological order + different whitespace/decimal formatting on overlapping Mar-Oct rows!
  '"12/15/2025","12/15/2025","12/15/2025","VOO","Vanguard S&P 500 ETF","Buy","0.500000","$560.00","($280.00)"',
  '"11/03/2025","11/03/2025","11/03/2025","","ACH Deposit","ACH","","","$500.00"',
  '"10/01/2025","10/01/2025","10/01/2025","","Gold Subscription Fee","GOLD","","","($5.00)"',
  '"9/05/2025","9/05/2025","9/05/2025","AAPL","Apple Inc.","Sell","0.500000","$230","$115"',
  '"9/05/2025","9/05/2025","9/05/2025","AAPL","Apple Inc.","Sell","0.5","$230.00","$115.00"',
  '"6/30/2025","6/30/2025","6/30/2025","VOO","Foreign Tax Withheld","NRAT","","","($0.50)"',
  '"6/30/2025","6/30/2025","6/30/2025","VOO","Cash Div: 2 shares\r\nExtra note","CDIV","","","$3.50"',
  '"5/15/2025","5/15/2025","5/15/2025","AAPL","Apple Inc.","Buy","0.123456","$200.00","($24.69)"',
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF","Buy","1.000000","$500","$500"',
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF","Buy","1","$500.00","($500.00)"',
].join('\n');

const RH_SINGLE_VOO_CSV = [
  '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF","Buy","1","$500.00","($500.00)"',
].join('\n');

const RH_TWO_VOO_CSV = [
  '"Activity Date","Process Date","Settle Date","Instrument","Description","Trans Code","Quantity","Price","Amount"',
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF","Buy","1.000000","$500.00","($500.00)"',
  '"3/10/2025","3/10/2025","3/10/2025","VOO","Vanguard S&P 500 ETF","Buy","1","$500.00","($500.00)"',
].join('\n');

describe('Bulletproof Brokerage Activity & Holdings Deduplication', () => {
  it('normalizes floating-point precision, -0.00, whitespace, ticker/code/broker casing, and redundant #1 suffixes', () => {
    const h1 = buildInvestmentActivityHash('2025-03-10', 'buy', ' voo ', 1.0, -500, ' buy ', 'Robinhood ');
    const h2 = buildInvestmentActivityHash('2025-03-10', 'buy', 'VOO', 1.0000001, -500.0001, 'BUY', 'robinhood', 1);
    expect(h1).toBe(h2);
    expect(h1).toBe('inv|2025-03-10|buy|VOO|1.000000|-500.00|BUY|robinhood');

    // Negative zero must never stringify as -0.00 / -0.000000
    const negZero = buildInvestmentActivityHash('2025-03-10', 'split', 'SPLT', -1e-12, -1e-12, 'SPL', 'Robinhood');
    expect(negZero).not.toContain('-0.00');
    expect(negZero).toBe('inv|2025-03-10|split|SPLT|0.000000|0.00|SPL|robinhood');

    // Legacy hash normalization catches drift across precision, casing, broker punctuation, and #1
    expect(
      normalizeInvestmentActivityHash('inv|2025-03-10|BUY| voo |1|-500| buy |E*TRADE#1'),
    ).toBe('inv|2025-03-10|buy|VOO|1.000000|-500.00|BUY|etrade');

    // Occurrence #2 must remain distinct from #1
    expect(
      normalizeInvestmentActivityHash('inv|2025-03-10|buy|VOO|1|-500|BUY|Robinhood#2'),
    ).toBe('inv|2025-03-10|buy|VOO|1.000000|-500.00|BUY|robinhood#2');

    // Audit #8: negative quantity in legacy hash must normalize via Math.abs
    expect(
      normalizeInvestmentActivityHash('inv|2025-03-10|sell|VOO|-1.000000|500.00|SELL|robinhood'),
    ).toBe('inv|2025-03-10|sell|VOO|1.000000|500.00|SELL|robinhood');
  });

  it('handles overlapping 12-month Robinhood Brokerage CSVs with zero duplicates and zero false reductions', () => {
    const janOct = parseExtractedText('rh_jan_oct.csv', RH_JAN_OCT_CSV, false, 'local:csv').investmentActivities!;
    const marDec = parseExtractedText('rh_mar_dec.csv', RH_MAR_DEC_CSV, false, 'local:csv').investmentActivities!;

    expect(janOct).toHaveLength(9);
    expect(marDec).toHaveLength(10);

    // 1. Both same-day VOO buys in Jan-Oct survive with distinct #1 and #2 hashes
    const vooBuys = janOct.filter((a) => a.ticker === 'VOO' && a.kind === 'buy');
    expect(vooBuys).toHaveLength(2);
    expect(vooBuys[0].importedHash).not.toBe(vooBuys[1].importedHash);

    // 2. Import Jan-Oct into empty vault -> all 9 accepted
    const firstBatch = classifyIncomingInvestmentActivities(janOct, []);
    expect(firstBatch.isDuplicate.filter(Boolean)).toHaveLength(0);

    const vaultAfterFirst: InvestmentActivity[] = janOct.map((d, i) => ({
      ...d,
      id: `v-${i}`,
      createdAt: '2025-10-05T00:00:00Z',
    }));

    // 3. Re-upload Jan-Oct -> 0 new, all 9 skipped
    const reupload = classifyIncomingInvestmentActivities(janOct, vaultAfterFirst);
    expect(reupload.isDuplicate.filter((x) => !x)).toHaveLength(0);

    // 4. Upload overlapping Mar-Dec (reverse order + decimal/description drift!) -> ONLY Nov & Dec (2 new) added!
    const overlap = classifyIncomingInvestmentActivities(marDec, vaultAfterFirst);
    const addedFromOverlap = marDec.filter((_, idx) => !overlap.isDuplicate[idx]);
    expect(addedFromOverlap).toHaveLength(2);
    expect(addedFromOverlap.map((a) => a.date).sort()).toEqual(['2025-11-03', '2025-12-15']);

    // 5. Simultaneous multi-file batch drop (Jan-Oct + Mar-Dec + duplicate Jan-Oct) -> exactly 11 unique rows!
    const staged = [
      ...janOct.map((a) => ({ ...a, _fileIdx: 0 })),
      ...marDec.map((a) => ({ ...a, _fileIdx: 1 })),
      ...janOct.map((a) => ({ ...a, _fileIdx: 2 })),
    ];
    const batchRes = classifyIncomingInvestmentActivities(staged, []);
    const accepted = staged.filter((_, i) => !batchRes.isDuplicate[i]);
    expect(accepted).toHaveLength(11);
    // Repeated same-day buys & sells preserved
    expect(accepted.filter((a) => a.date === '2025-03-10' && a.ticker === 'VOO')).toHaveLength(2);
    expect(accepted.filter((a) => a.date === '2025-09-05' && a.ticker === 'AAPL')).toHaveLength(2);
  });

  it('enforces exact multiset cardinality on brokerage same-day repeats (1-vs-2 adds 1, 2-vs-2 adds 0)', () => {
    const oneVoo = parseExtractedText('rh_1.csv', RH_SINGLE_VOO_CSV, false, 'local:csv').investmentActivities!;
    const twoVoo = parseExtractedText('rh_2.csv', RH_TWO_VOO_CSV, false, 'local:csv').investmentActivities!;

    const vaultOne: InvestmentActivity[] = oneVoo.map((d, i) => ({
      ...d,
      id: `o-${i}`,
      createdAt: '2025-03-11T00:00:00Z',
    }));

    // Vault has 1, CSV has 2 -> adds exactly 1 (#2)
    const oneVsTwo = classifyIncomingInvestmentActivities(twoVoo, vaultOne);
    expect(oneVsTwo.isDuplicate).toEqual([true, false]);

    const vaultTwo: InvestmentActivity[] = twoVoo.map((d, i) => ({
      ...d,
      id: `t-${i}`,
      createdAt: '2025-03-11T00:00:00Z',
    }));

    // Vault has 2, CSV has 2 -> adds 0
    const twoVsTwo = classifyIncomingInvestmentActivities(twoVoo, vaultTwo);
    expect(twoVsTwo.isDuplicate).toEqual([true, true]);
  });

  it('preserves same-minute unhashed legacy repeats while collapsing re-imports and drifted hashes', () => {
    const legacyRows: InvestmentActivity[] = [
      // Two legitimate same-day buys imported together in the same minute without importedHash
      {
        id: 'leg-1',
        date: '2025-03-10',
        kind: 'buy',
        ticker: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        transCode: 'Buy',
        quantity: 1,
        amount: -500,
        currency: 'USD',
        broker: 'Robinhood',
        importedHash: '',
        createdAt: '2025-03-11T10:00:05Z',
      },
      {
        id: 'leg-2',
        date: '2025-03-10',
        kind: 'buy',
        ticker: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        transCode: 'Buy',
        quantity: 1,
        amount: -500,
        currency: 'USD',
        broker: 'Robinhood',
        importedHash: '',
        createdAt: '2025-03-11T10:00:05Z',
      },
      // Accidental duplicate re-import 2 days later
      {
        id: 'leg-dup',
        date: '2025-03-10',
        kind: 'buy',
        ticker: ' voo ',
        name: 'Vanguard S&P 500 ETF',
        transCode: 'BUY',
        quantity: 1.0,
        amount: -500.0,
        currency: 'USD',
        broker: ' Robinhood ',
        importedHash: '',
        createdAt: '2025-03-13T09:00:00Z',
      },
      // Drifted hash copy of #1
      {
        id: 'drifted-1',
        date: '2025-03-10',
        kind: 'buy',
        ticker: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        transCode: 'BUY',
        quantity: 1,
        amount: -500,
        currency: 'USD',
        broker: 'Robinhood',
        importedHash: 'inv|2025-03-10|BUY|voo|1|-500|buy|Robinhood #1',
        createdAt: '2025-04-01T00:00:00Z',
      },
    ];

    const res = deduplicateInvestmentActivities(legacyRows);
    expect(res.activities).toHaveLength(2);
    expect(res.removedCount).toBe(2);

    // Re-normalizing is strictly idempotent
    const normalized = normalizeVaultData({ investmentActivities: legacyRows });
    const reNormalized = normalizeVaultData(normalized);
    expect(reNormalized.investmentActivities).toEqual(normalized.investmentActivities);
  });

  it('deduplicates holdings by normalized (broker, symbol) and keeps latest updatedAt', () => {
    expect(canonicalHoldingKey(' Robinhood ', ' voo ')).toBe('robinhood::VOO');
    // Audit #9: broker punctuation and ticker internal whitespace collapse identically
    expect(canonicalHoldingKey('E*TRADE', 'BRK B')).toBe(canonicalHoldingKey('E-Trade', 'BRKB'));
    expect(canonicalHoldingKey('E*TRADE', 'VOO')).toBe(canonicalHoldingKey('ETRADE', 'VOO'));
    const holdings: InvestmentHolding[] = [
      {
        id: 'h-old',
        symbol: ' voo ',
        name: 'Vanguard S&P 500',
        assetClass: 'etf',
        quantity: 2,
        avgCost: 500,
        currentPrice: 520,
        marketValue: 1040,
        costBasis: 1000,
        currency: 'USD',
        broker: 'robinhood ',
        updatedAt: '2025-05-01T00:00:00Z',
      },
      {
        id: 'h-new',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        assetClass: 'etf',
        quantity: 2,
        avgCost: 500,
        currentPrice: 605,
        marketValue: 1210,
        costBasis: 1000,
        currency: 'USD',
        broker: 'Robinhood',
        updatedAt: '2025-06-15T12:00:00Z',
      },
      {
        id: 'h-fid',
        symbol: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        assetClass: 'etf',
        quantity: 1,
        avgCost: 480,
        currentPrice: 605,
        marketValue: 605,
        costBasis: 480,
        currency: 'USD',
        broker: 'Fidelity',
        updatedAt: '2025-06-15T12:00:00Z',
      },
    ];

    const res = deduplicateHoldings(holdings);
    expect(res.removedCount).toBe(1);
    expect(res.holdings).toHaveLength(2);
    expect(res.holdings.find((h) => h.broker === 'Robinhood')?.currentPrice).toBe(605);
    expect(res.holdings.find((h) => h.broker === 'Fidelity')?.quantity).toBe(1);

    const normalized = normalizeVaultData({ holdings });
    expect(normalized.holdings).toHaveLength(2);
  });

  it('maintains strict Robinhood Brokerage CSV vs Robinhood Gold Card CSV separation', () => {
    const brok = parseExtractedText('rh_brokerage.csv', RH_SINGLE_VOO_CSV, false, 'local:csv');
    expect(brok.kind).toBe('robinhood_brokerage_csv');
    expect(brok.transactions).toHaveLength(0);
    expect(brok.investmentActivities).toHaveLength(1);

    const cardCsv = [
      'Date,Time,Cardholder,Amount,Points,Balance,Status,Type,Merchant,Description',
      '2025-03-10,"2:00 PM","Test User",15.50,46,100.00,Posted,Purchase,"Halal Eatz","HALAL EATZ BURLINGTON MA"',
    ].join('\n');
    const card = parseExtractedText('rh_gold.csv', cardCsv, false, 'local:csv');
    expect(card.kind).toBe('robinhood_card_csv');
    expect(card.transactions).toHaveLength(1);
    expect(card.investmentActivities).toBeUndefined();
  });

  it('deduplicates updated portfolio screenshot re-uploads and imports only new lots', () => {
    const firstSheet = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price Per Stock % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      '1 4 Feb 2026 AAPL Apple Inc. $ 210.00 $ 420.00 2.0000 $ 225.00 7.14% $ 450.00 $ 30.00 85.50 ₹ 35,910.00',
      '2 18 Mar 2026 SPUS SP Funds S&P 500 Sharia ETF $ 42.50 $ 1200.00 28.2353 $ 40.00 -5.88% $ 1,129.41 -$ 70.59 86.20 ₹ 1,03,440.00',
    ].join('\n');
    const updatedSheet = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares Current Price Per Stock % Change Portfolio Price Gain USD-INR Rate Price Paid (INR)',
      // Existing lots now show updated current prices/gains
      '1 4 Feb 2026 AAPL Apple Inc. $ 210.00 $ 420.00 2.0000 $ 240.00 14.29% $ 480.00 $ 60.00 85.50 ₹ 35,910.00',
      '2 18 Mar 2026 SPUS SP Funds S&P 500 Sharia ETF $ 42.50 $ 1200.00 28.2353 $ 44.00 3.53% $ 1,242.35 $ 42.35 86.20 ₹ 1,03,440.00',
      // Two brand-new lots
      '3 21 Jul 2026 MSFT Microsoft Corp $ 400.00 $ 600.00 1.5000 $ 412.00 3.00% $ 618.00 $ 18.00 86.00 ₹ 51,600.00',
      '4 15 Aug 2026 VGT Vanguard Information Technology ETF $ 600.00 $ 300.00 0.5000 $ 630.00 5.00% $ 315.00 $ 15.00 87.00 ₹ 26,100.00',
    ].join('\n');

    const first = parseExtractedText('shot_v1.png', firstSheet, true, 'local:tesseract').investmentActivities!;
    const vault: InvestmentActivity[] = first.map((d, i) => ({
      ...d,
      id: `pf-${i}`,
      createdAt: '2026-04-01T00:00:00Z',
    }));

    const second = parseExtractedText('shot_v2.png', updatedSheet, true, 'local:tesseract').investmentActivities!;
    const res = classifyIncomingInvestmentActivities(second, vault);
    const added = second.filter((_, i) => !res.isDuplicate[i]);
    expect(added).toHaveLength(2);
    expect(added.map((a) => a.ticker)).toEqual(['MSFT', 'VGT']);
  });

  it('matches manual 6-decimal entries against 4-decimal screenshot/PDF lots with tiny rounding wobble', () => {
    const manualLot: InvestmentActivity = {
      id: 'manual-1',
      date: '2026-03-18',
      kind: 'buy',
      ticker: 'SPUS',
      name: 'SP Funds S&P 500 Sharia ETF',
      transCode: 'BUY',
      quantity: 28.235294,
      price: 42.5,
      amount: -1200.0,
      currency: 'USD',
      broker: 'My Tracker',
      importedHash: buildInvestmentActivityHash('2026-03-18', 'buy', 'SPUS', 28.235294, -1200.0, 'BUY', 'My Tracker', 1),
      createdAt: '2026-03-19T00:00:00Z',
    };

    // Re-imported screenshot rounded shares to 4 decimals and paid drifted by $0.03
    const incomingOcr = [
      {
        date: '2026-03-18',
        kind: 'buy' as const,
        ticker: 'SPUS',
        name: 'SP Funds S&P 500 Sharia ETF',
        transCode: 'BUY',
        quantity: 28.2353,
        price: 42.501,
        amount: -1200.03,
        currency: 'USD' as const,
        broker: 'Personal Portfolio',
        importedHash: buildInvestmentActivityHash('2026-03-18', 'buy', 'SPUS', 28.2353, -1200.03, 'BUY', 'Personal Portfolio', 1),
      },
    ];

    const res = classifyIncomingInvestmentActivities(incomingOcr, [manualLot]);
    expect(res.isDuplicate).toEqual([true]);
    expect(res.canonicalHashes[0]).toBe(manualLot.importedHash);
  });

  it('deduplicates simultaneous multi-file PDF + Screenshot drop of the same portfolio sheet', () => {
    const pdfRows = [
      {
        date: '2026-05-12',
        kind: 'buy' as const,
        ticker: 'MSFT',
        name: 'Microsoft Corp',
        transCode: 'BUY',
        quantity: 1.50012,
        price: 400,
        amount: -600.05,
        currency: 'USD' as const,
        broker: 'Personal Portfolio',
        importedHash: buildInvestmentActivityHash('2026-05-12', 'buy', 'MSFT', 1.50012, -600.05, 'BUY', 'Personal Portfolio', 1),
        _fileIdx: 0,
      },
    ];
    const imgRows = [
      {
        date: '2026-05-12',
        kind: 'buy' as const,
        ticker: 'MSFT',
        name: 'Microsoft Corp',
        transCode: 'BUY',
        quantity: 1.5,
        price: 400,
        amount: -600.02,
        currency: 'USD' as const,
        broker: 'Personal Portfolio',
        importedHash: buildInvestmentActivityHash('2026-05-12', 'buy', 'MSFT', 1.5, -600.02, 'BUY', 'Personal Portfolio', 1),
        _fileIdx: 1,
      },
    ];

    const staged = [...pdfRows, ...imgRows];
    const res = classifyIncomingInvestmentActivities(staged, []);
    expect(res.isDuplicate).toEqual([false, true]);
  });

  it('preserves legitimate same-day repeat buys in one portfolio sheet and skips both on re-upload', () => {
    const sheetWithRepeats = [
      'Detailed Portfolio',
      'SNo. Date Symbol Name Price (Avg) Price Paid Shares',
      '1 4 Feb 2026 AAPL Apple Inc. $ 210.00 $ 420.00 2.0000',
      '2 4 Feb 2026 AAPL Apple Inc. $ 210.00 $ 420.00 2.0000',
    ].join('\n');

    const first = parseExtractedText('repeats.png', sheetWithRepeats, true, 'local:tesseract').investmentActivities!;
    expect(first).toHaveLength(2);

    const firstCheck = classifyIncomingInvestmentActivities(first, []);
    expect(firstCheck.isDuplicate).toEqual([false, false]);

    const vault: InvestmentActivity[] = first.map((d, i) => ({
      ...d,
      id: `rep-${i}`,
      createdAt: '2026-02-05T00:00:00Z',
    }));

    const secondCheck = classifyIncomingInvestmentActivities(first, vault);
    expect(secondCheck.isDuplicate).toEqual([true, true]);
  });

  it('strictly isolates Personal Portfolio lots from protected US brokerages like Robinhood', () => {
    const rhLot: InvestmentActivity = {
      id: 'rh-voo-1',
      date: '2026-02-04',
      kind: 'buy',
      ticker: 'VOO',
      name: 'Vanguard S&P 500 ETF',
      transCode: 'Buy',
      quantity: 1,
      price: 500,
      amount: -500,
      currency: 'USD',
      broker: 'Robinhood',
      importedHash: buildInvestmentActivityHash('2026-02-04', 'buy', 'VOO', 1, -500, 'Buy', 'Robinhood', 1),
      createdAt: '2026-02-05T00:00:00Z',
    };

    const personalLot = [
      {
        date: '2026-02-04',
        kind: 'buy' as const,
        ticker: 'VOO',
        name: 'Vanguard S&P 500 ETF',
        transCode: 'BUY',
        quantity: 1,
        price: 500,
        amount: -500,
        currency: 'USD' as const,
        broker: 'Personal Portfolio',
        importedHash: buildInvestmentActivityHash('2026-02-04', 'buy', 'VOO', 1, -500, 'BUY', 'Personal Portfolio', 1),
      },
    ];

    const res = classifyIncomingInvestmentActivities(personalLot, [rhLot]);
    expect(res.isDuplicate).toEqual([false]);
  });
});
