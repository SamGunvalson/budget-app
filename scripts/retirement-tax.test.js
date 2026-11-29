import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  bucketTotal,
  contribute,
  deduction,
  fillCeiling,
  growBuckets,
  incomeTax,
  retiredYear,
  seniorDeduction,
  taxableSocialSecurity,
} from '../src/utils/retirementTax.js';
import { householdAt, incomeParts, rmdDue, runCycle, runHistorical, taxedFiNumber } from '../src/utils/retirement.js';
import { rmdDivisor, rmdStartAge } from '../src/data/taxTables.js';
import { HISTORICAL_RETURNS } from '../src/data/historicalReturns.js';

const empty = { tx: 0, txb: 0, tr: 0, ro: 0, rob: 0, hs: 0 };
const year = (overrides) => ({
  age: 65, people65: 1, status: 'single', stateRate: 0, priceIndex: 1, spend: 40_000_00,
  income: { ss: 0, ordinary: 0, free: 0 }, strategy: { type: 'conventional' }, rmd: 0, unseasoned: 0,
  ...overrides,
});

test('ordinary income uses the 2026 brackets and standard deduction', () => {
  // $100k − $16,100 = $83,900 taxable: 1,240 + 4,560 + 7,370.
  assert.equal(incomeTax({ ordinary: 100_000_00, status: 'single' }).federal, 13_170_00);
  assert.equal(incomeTax({ ordinary: 16_100_00, status: 'single' }).federal, 0);
  assert.equal(incomeTax({ ordinary: 32_200_00, status: 'mfj' }).federal, 0);
  assert.equal(deduction('mfj', 2), 32_200_00 + 2 * 1_650_00);
  assert.equal(incomeTax({ ordinary: 18_150_00, status: 'single', people65: 1 }).federal, 0);
});

test('capital gains stack on top of ordinary income', () => {
  assert.equal(incomeTax({ gains: 60_000_00, status: 'mfj' }).federal, 0);
  // Ordinary taxable 43,900 (tax 5,020); 5,550 of gains at 0%, 14,450 at 15% (2,167.50).
  assert.equal(incomeTax({ ordinary: 60_000_00, gains: 20_000_00, status: 'single' }).federal, 7_187_50);
  // Above the 15% ceiling gains pay 20% (+3.8% NIIT over $200k MAGI).
  const big = incomeTax({ gains: 1_000_000_00, status: 'single' });
  assert.ok(big.federal > 0.15 * 1_000_000_00);
});

test('Social Security is taxed by the provisional-income worksheet', () => {
  assert.equal(taxableSocialSecurity(30_000_00, 0, 'single'), 0);
  // Provisional 50k: 0.85 × 16k + min(20k, 4.5k) = 18.1k.
  assert.equal(taxableSocialSecurity(40_000_00, 30_000_00, 'single'), 18_100_00);
  assert.equal(taxableSocialSecurity(40_000_00, 1_000_000_00, 'single'), 34_000_00);
  // Thresholds are not indexed, so inflation makes more of it taxable.
  assert.ok(taxableSocialSecurity(30_000_00, 10_000_00, 'single', 2) > taxableSocialSecurity(30_000_00, 10_000_00, 'single', 1));
});

test('state tax is a flat rate above the standard deduction, excluding Social Security', () => {
  assert.equal(incomeTax({ ordinary: 50_000_00, status: 'single', stateRate: 0.05 }).state, 1_695_00);
  assert.equal(incomeTax({ ss: 50_000_00, status: 'single', stateRate: 0.05 }).state, 0);
});

test('a Traditional withdrawal is grossed up so spending is met after tax', () => {
  const r = retiredYear({ ...empty, tr: 1_000_000_00 }, year());
  assert.equal(r.failed, false);
  const withdrawn = 1_000_000_00 - r.buckets.tr;
  assert.ok(Math.abs(withdrawn - r.tax - 40_000_00) <= 100, `net ${withdrawn - r.tax}`);
  assert.equal(r.tax, incomeTax({ ordinary: withdrawn, status: 'single', people65: 1 }).total);
  assert.equal(r.penalty, 0);
});

test('Roth and HSA money is tax-free; taxable sales only tax the gain', () => {
  const roth = retiredYear({ ...empty, ro: 500_000_00, rob: 100_000_00 }, year());
  assert.equal(roth.tax, 0);
  assert.equal(roth.buckets.ro, 460_000_00);
  const hsa = retiredYear({ ...empty, hs: 500_000_00 }, year({ age: 45, people65: 0 }));
  assert.equal(hsa.tax + hsa.penalty, 0);
  // Half the taxable value is gain; $40k sold realizes $20k, inside the 0% band.
  const tx = retiredYear({ ...empty, tx: 100_000_00, txb: 50_000_00 }, year());
  assert.equal(tx.tax, 0);
  assert.equal(tx.buckets.tx, 60_000_00);
  assert.equal(tx.buckets.txb, 30_000_00);
});

test('before 59½ Traditional withdrawals pay the 10% penalty; taxable and Roth basis come first', () => {
  const early = retiredYear({ ...empty, tr: 1_000_000_00 }, year({ age: 50, people65: 0 }));
  const withdrawn = 1_000_000_00 - early.buckets.tr;
  assert.equal(early.penalty, Math.round(withdrawn * 0.1));
  const ordered = retiredYear({ ...empty, tx: 30_000_00, txb: 30_000_00, tr: 500_000_00, ro: 100_000_00, rob: 20_000_00 },
    year({ age: 50, people65: 0 }));
  assert.equal(ordered.buckets.tx, 0);
  assert.equal(ordered.buckets.ro, 90_000_00); // $10k of basis covers the rest
  assert.equal(ordered.buckets.tr, 500_000_00); // penalized Traditional untouched
  assert.equal(ordered.penalty, 0);
  // Conversions under 5 years old pay only the 10% penalty (no second income
  // tax), which still beats taxed-and-penalized Traditional money.
  const young = retiredYear({ ...empty, tr: 500_000_00, ro: 100_000_00, rob: 100_000_00 }, year({ age: 50, people65: 0, unseasoned: 100_000_00 }));
  assert.equal(young.tax, 0);
  assert.equal(young.buckets.tr, 500_000_00);
  assert.equal(young.buckets.ro, 100_000_00 - 44_444_44);
  assert.equal(young.penalty, 4_444_44);
  assert.equal(young.unseasonedUsed, 44_444_44);
});

test('bracket filling draws Traditional up to the bracket before taxable', () => {
  const b = { ...empty, tx: 500_000_00, txb: 500_000_00, tr: 500_000_00 };
  const conventional = retiredYear(b, year());
  assert.equal(conventional.buckets.tr, 500_000_00);
  const fill = retiredYear(b, year({ strategy: { type: 'fill', bracket_top: 'deduction' } }));
  assert.equal(500_000_00 - fill.buckets.tr, deduction('single', 1));
  assert.equal(fill.tax, 0);
  assert.equal(fillCeiling({ bracket_top: '12' }, 'single', 0), 16_100_00 + 50_400_00);
});

test('the Roth ladder converts up to the bracket without counting it as spending', () => {
  const r = retiredYear({ ...empty, tx: 500_000_00, txb: 500_000_00, tr: 500_000_00 },
    year({ age: 45, people65: 0, strategy: { type: 'ladder', bracket_top: 'deduction' } }));
  assert.equal(r.conversion, 16_100_00);
  assert.equal(r.buckets.tr, 500_000_00 - 16_100_00);
  assert.equal(r.buckets.ro, 16_100_00);
  assert.equal(r.buckets.rob, 16_100_00);
  assert.equal(r.tax, 0);
});

test('RMDs are forced and any excess is reinvested in taxable', () => {
  assert.equal(rmdStartAge(1955), 73);
  assert.equal(rmdStartAge(1990), 75);
  assert.equal(rmdDivisor(75), 24.6);
  const rmd = 100_000_00;
  const r = retiredYear({ ...empty, tr: 2_000_000_00 }, year({ age: 80, spend: 20_000_00, rmd }));
  assert.equal(r.buckets.tr, 2_000_000_00 - rmd);
  assert.equal(r.buckets.tx, rmd - 20_000_00 - r.tax);
  assert.equal(r.buckets.txb, r.buckets.tx);
});

test('a year that cannot be covered fails', () => {
  const r = retiredYear({ ...empty, tr: 10_000_00 }, year());
  assert.equal(r.failed, true);
});

test('contributions follow the mix and add basis', () => {
  const b = contribute(empty, 10_000_00, { tx: 0.5, tr: 0.3, ro: 0.2, hs: 0 });
  assert.deepEqual(b, { tx: 5_000_00, txb: 5_000_00, tr: 3_000_00, ro: 2_000_00, rob: 2_000_00, hs: 0 });
  assert.equal(bucketTotal(b), 10_000_00);
});

const base = {
  people: [{ age: 65, endAge: 95 }], portfolio: 1_000_000_00, annualSavings: 0, yearsToRetire: 0, spending: 40_000_00,
  model: { type: 'constant' }, incomes: [], stockPct: 75, expenseBp: 18,
};
const withTax = (buckets, strategy = { type: 'conventional' }) => ({
  ...base, buckets, mix: { tx: 1, tr: 0, ro: 0, hs: 0 }, tax: { status: 'single', stateRate: 0, rmdAge: 75, strategy },
});

test('an all-Roth portfolio backtests like the untaxed engine', () => {
  const roth = runHistorical(withTax({ ...empty, ro: 1_000_000_00, rob: 1_000_000_00 }), HISTORICAL_RETURNS);
  const plain = runHistorical(base, HISTORICAL_RETURNS);
  assert.equal(roth.successRate, plain.successRate);
  assert.equal(roth.tax.lifetime, 0);
});

test('taxes lower success for an all-Traditional portfolio and are reported', () => {
  const trad = runHistorical(withTax({ ...empty, tr: 1_000_000_00 }), HISTORICAL_RETURNS);
  const plain = runHistorical(base, HISTORICAL_RETURNS);
  assert.ok(trad.successRate < plain.successRate);
  assert.ok(trad.tax.firstYear > 0);
  assert.ok(trad.tax.lifetime > trad.tax.firstYear);
  assert.equal(trad.tax.byYear.length, 30);
  const cycle = runCycle(withTax({ ...empty, tr: 1_000_000_00 }), HISTORICAL_RETURNS.slice(100, 130));
  assert.equal(cycle.taxes.length, 30);
});

test('the FI number grows to cover tax on Traditional withdrawals', () => {
  const plain = taxedFiNumber(base, 400);
  assert.equal(plain.fiNumber, 1_000_000_00);
  const trad = taxedFiNumber(withTax({ ...empty, tr: 1_000_000_00 }), 400);
  assert.ok(trad.fiNumber > 1_050_000_00 && trad.fiNumber < 1_200_000_00, `got ${trad.fiNumber}`);
  assert.ok(trad.tax > 0);
});

// ── Review regressions ──────────────────────────────────────────────────────

test('high marginal rates still converge instead of failing a rich portfolio', () => {
  const r = retiredYear({ ...empty, tr: 10_000_000_00 }, year({ age: 50, people65: 0, stateRate: 0.05, spend: 150_000_00 }));
  assert.equal(r.failed, false);
  const withdrawn = 10_000_000_00 - r.buckets.tr;
  const net = withdrawn - r.tax - r.penalty + r.buckets.tx; // any overshoot is reinvested in taxable
  assert.ok(net - 150_000_00 >= 0 && withdrawn - r.tax - r.penalty >= 150_000_00 - 1);
  assert.ok(withdrawn > 220_000_00 && withdrawn < 235_000_00, `withdrew ${withdrawn}`);
});

test('cost basis is nominal, so inflation-only gains are taxable', () => {
  const grown = growBuckets({ ...empty, tx: 100_000_00, txb: 100_000_00, ro: 50_000_00, rob: 50_000_00 }, 0, 0.1);
  assert.equal(grown.tx, 100_000_00);
  assert.equal(grown.txb, 90_909_09); // $9,090.91 of gain in today's dollars
  assert.equal(grown.rob, 45_454_55);
});

test('the 2025–2028 senior deduction applies with its phase-out and expiry', () => {
  const tax = (o) => incomeTax({ ordinary: 24_150_00, status: 'single', people65: 1, ...o }).federal;
  assert.equal(tax({ calendarYear: 2026 }), 0);
  assert.equal(tax({ calendarYear: 2029 }), 60_000);
  assert.equal(seniorDeduction({ status: 'single', people65: 1, magi: 50_000_00, calendarYear: 2026 }), 6_000_00);
  // 6% of the $25k over $75k = $1,500 off each person's $6,000.
  assert.equal(seniorDeduction({ status: 'single', people65: 1, magi: 100_000_00, calendarYear: 2026 }), 4_500_00);
  assert.equal(seniorDeduction({ status: 'mfj', people65: 2, magi: 175_000_00, calendarYear: 2027 }), 9_000_00);
  assert.equal(seniorDeduction({ status: 'single', people65: 1, magi: 200_000_00, calendarYear: 2026 }), 0);
});

test('the FI number includes RMDs due at the retirement age', () => {
  const old = { ...withTax({ ...empty, tr: 1_000_000_00 }), people: [{ age: 85, endAge: 95 }] };
  const fi = taxedFiNumber(old, 400);
  const noRmd = retiredYear({ ...empty, tr: fi.fiNumber }, year({ age: 85 }));
  const rmd = retiredYear({ ...empty, tr: fi.fiNumber }, year({ age: 85, rmd: rmdDue(old, 85, fi.fiNumber) }));
  assert.ok(rmd.tax > noRmd.tax);
  assert.ok(Math.abs(fi.tax - rmd.tax) < 100_00, `fi tax ${fi.tax} vs ${rmd.tax}`);
});

test('after a death: streams stop, survivor keeps the larger Social Security, filing becomes single', () => {
  const inputs = {
    people: [{ age: 80, endAge: 82 }, { age: 70, endAge: 95 }],
    tax: { status: 'mfj' },
    startYear: 2026,
    incomes: [
      { person: 0, startAge: 65, annual: 30_000_00, inflationAdjusted: true, kind: 'social_security' },
      { person: 0, startAge: 65, annual: 10_000_00, inflationAdjusted: true, kind: 'ordinary' },
      { person: 1, startAge: 67, annual: 12_000_00, inflationAdjusted: true, kind: 'social_security' },
    ],
  };
  assert.deepEqual(incomeParts(inputs, 1), { ss: 42_000_00, ordinary: 10_000_00, free: 0 });
  assert.deepEqual(incomeParts(inputs, 2), { ss: 30_000_00, ordinary: 0, free: 0 });
  assert.equal(householdAt(inputs, 1).status, 'mfj');
  assert.equal(householdAt(inputs, 1).people65, 2);
  const after = householdAt(inputs, 2);
  assert.equal(after.status, 'single');
  assert.equal(after.age, 72);
  assert.equal(after.people65, 1);
  assert.equal(after.calendarYear, 2028);
});
