import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  earliestRetirement,
  fiNumber,
  horizonYears,
  incomeParts,
  projectToFI,
  runCycle,
  runHistorical,
  solveMaxSpending,
} from '../src/utils/retirement.js';
import { HISTORICAL_RETURNS, HISTORICAL_SOURCE } from '../src/data/historicalReturns.js';

const flat = (years, r = 0, cpi = 0) => Array.from({ length: years }, (_, i) => ({ year: 1900 + i, stocks: r, bonds: r, cpi }));

const base = {
  people: [{ age: 65, endAge: 95 }],
  portfolio: 1_000_000_00,
  annualSavings: 0,
  yearsToRetire: 0,
  spending: 40_000_00,
  model: { type: 'constant' },
  incomes: [],
  stockPct: 75,
  expenseBp: 0,
};

test('historical data is complete, ordered and plausible', () => {
  assert.equal(HISTORICAL_RETURNS[0].year, HISTORICAL_SOURCE.firstYear);
  assert.equal(HISTORICAL_RETURNS.at(-1).year, HISTORICAL_SOURCE.lastYear);
  HISTORICAL_RETURNS.forEach((r, i) => {
    assert.equal(r.year, HISTORICAL_SOURCE.firstYear + i);
    for (const k of ['stocks', 'bonds', 'cpi']) assert.ok(Math.abs(r[k]) < 1, `${r.year} ${k}`);
  });
  const geo = (k) => Math.exp(HISTORICAL_RETURNS.reduce((s, r) => s + Math.log(1 + r[k]), 0) / HISTORICAL_RETURNS.length) - 1;
  assert.ok(geo('stocks') > 0.05 && geo('stocks') < 0.09, 'long-run real stock return near 6-7%');
  assert.ok(geo('bonds') > 0 && geo('bonds') < 0.04);
});

test('fiNumber and horizon', () => {
  assert.equal(fiNumber(40_000_00, 400), 1_000_000_00);
  assert.equal(fiNumber(40_000_00, 0), 0);
  assert.equal(fiNumber(-5, 400), 0);
  assert.equal(horizonYears(base), 30);
  assert.equal(horizonYears({ people: [{ age: 40, endAge: 90 }, { age: 30, endAge: 95 }] }), 65);
});

test('with flat 0% returns the cycle is exact arithmetic', () => {
  const r = runCycle({ ...base, portfolio: 100_00, spending: 30_00, people: [{ age: 60, endAge: 63 }] }, flat(3));
  assert.deepEqual(r.balances, [100_00, 70_00, 40_00, 10_00]);
  assert.equal(r.failedAt, null);
  const fail = runCycle({ ...base, portfolio: 100_00, spending: 40_00, people: [{ age: 60, endAge: 63 }] }, flat(3));
  assert.equal(fail.failedAt, 2);
  assert.deepEqual(fail.balances, [100_00, 60_00, 20_00, 0]);
});

test('saving years add savings then grow; withdrawals come first each year', () => {
  const r = runCycle(
    { ...base, portfolio: 1000_00, annualSavings: 100_00, yearsToRetire: 2, spending: 50_00, people: [{ age: 40, endAge: 43 }] },
    flat(3, 0.1),
  );
  // (1000+100)*1.1 = 1210; (1210+100)*1.1 = 1441; (1441-50)*1.1 = 1530.10
  assert.deepEqual(r.balances, [1000_00, 1210_00, 1441_00, 1530_10]);
  assert.deepEqual(r.spends, [null, null, 50_00]);
});

test('fees reduce returns and the mix weights stocks vs bonds', () => {
  const rows = [{ year: 2000, stocks: 0.1, bonds: 0, cpi: 0 }];
  const one = { ...base, spending: 0, portfolio: 1000_00, people: [{ age: 60, endAge: 61 }] };
  assert.equal(runCycle({ ...one, stockPct: 100 }, rows).endBalance, 1100_00);
  assert.equal(runCycle({ ...one, stockPct: 50 }, rows).endBalance, 1050_00);
  assert.equal(runCycle({ ...one, stockPct: 100, expenseBp: 100 }, rows).endBalance, 1090_00);
});

test('income streams start at their age and non-COLA streams lose value', () => {
  const inputs = { ...base, people: [{ age: 60, endAge: 90 }, { age: 58, endAge: 90 }], incomes: [
    { person: 0, startAge: 62, annual: 10_000_00, inflationAdjusted: true },
    { person: 1, startAge: 60, annual: 5_000_00, inflationAdjusted: false },
  ] };
  const incomeAt = (t, priceIndex) => {
    const p = incomeParts(inputs, t, priceIndex);
    return p.ss + p.ordinary + p.free;
  };
  assert.equal(incomeAt(0), 0);
  assert.equal(incomeAt(2), 15_000_00);
  assert.equal(incomeAt(2, 1.25), 14_000_00);
  // Income covering all spending never touches the portfolio.
  const covered = runCycle({ ...base, spending: 10_000_00, people: [{ age: 70, endAge: 75 }], portfolio: 0,
    incomes: [{ person: 0, startAge: 67, annual: 12_000_00, inflationAdjusted: true }] }, flat(5));
  assert.equal(covered.failedAt, null);
});

test('zero spending always succeeds; more spending never raises success', () => {
  assert.equal(runHistorical({ ...base, spending: 0 }, HISTORICAL_RETURNS).successRate, 1);
  let prev = 1;
  for (const s of [30, 40, 50, 60, 80]) {
    const rate = runHistorical({ ...base, spending: s * 1000_00 }, HISTORICAL_RETURNS).successRate;
    assert.ok(rate <= prev, `${s}k`);
    prev = rate;
  }
});

test('4% rule, 30 years, 75/25 matches the classic ~95% result', () => {
  const h = runHistorical({ ...base, expenseBp: 18 }, HISTORICAL_RETURNS);
  assert.equal(h.cycles, HISTORICAL_RETURNS.length - 30 + 1);
  assert.ok(h.successRate >= 0.92 && h.successRate <= 0.99, `got ${h.successRate}`);
  assert.equal(h.series.length, 31);
  assert.ok(h.series.every((p) => p.p10 <= p.p50 && p.p50 <= p.p90));
  assert.equal(h.series[0].p50, base.portfolio);
});

test('plans longer than the history return null', () => {
  assert.equal(runHistorical({ ...base, people: [{ age: 0, endAge: 200 }] }, HISTORICAL_RETURNS), null);
  assert.equal(solveMaxSpending({ ...base, people: [{ age: 0, endAge: 200 }] }, HISTORICAL_RETURNS, 0.95), null);
});

test('solveMaxSpending finds the boundary and is monotonic in the target', () => {
  const s95 = solveMaxSpending(base, HISTORICAL_RETURNS, 0.95);
  const s100 = solveMaxSpending(base, HISTORICAL_RETURNS, 1);
  assert.ok(s100 <= s95);
  assert.equal(s95 % 100_00, 0);
  assert.ok(runHistorical({ ...base, spending: s95 }, HISTORICAL_RETURNS).successRate >= 0.95);
  assert.ok(runHistorical({ ...base, spending: s95 + 200_00 }, HISTORICAL_RETURNS).successRate < 0.95);
  // Flat zero returns: exactly portfolio / years.
  assert.equal(solveMaxSpending({ ...base, portfolio: 300_000_00 }, flat(30), 1), 10_000_00);
});

test('earliestRetirement: more savings never delays it', () => {
  const young = { ...base, people: [{ age: 35, endAge: 95 }], portfolio: 200_000_00, spending: 50_000_00 };
  const a = earliestRetirement({ ...young, annualSavings: 30_000_00 }, HISTORICAL_RETURNS, 0.95);
  const b = earliestRetirement({ ...young, annualSavings: 60_000_00 }, HISTORICAL_RETURNS, 0.95);
  assert.ok(a && b);
  assert.ok(b.yearsToRetire <= a.yearsToRetire);
  assert.ok(a.successRate >= 0.95);
  // Already enough: retire now.
  assert.equal(earliestRetirement({ ...young, portfolio: 5_000_000_00 }, HISTORICAL_RETURNS, 0.95).yearsToRetire, 0);
  // Never enough.
  assert.equal(earliestRetirement({ ...young, portfolio: 0, annualSavings: 0 }, HISTORICAL_RETURNS, 0.95), null);
});

test('percent model never fails without a floor and respects its floor', () => {
  const pct = { ...base, model: { type: 'percent', rate_bp: 500, floor_pct: 0 } };
  assert.equal(runHistorical(pct, HISTORICAL_RETURNS).successRate, 1);
  const r = runCycle({ ...pct, portfolio: 100_000_00, people: [{ age: 60, endAge: 62 }] }, flat(2));
  assert.deepEqual(r.spends, [5_000_00, 4_750_00]);
  const floored = runCycle({ ...base, portfolio: 100_000_00, spending: 10_000_00, model: { type: 'percent', rate_bp: 100, floor_pct: 50 },
    people: [{ age: 60, endAge: 61 }] }, flat(1));
  assert.deepEqual(floored.spends, [5_000_00]);
});

test('guardrails cut after losses, raise after gains, and stop at the floor', () => {
  const g = { ...base, portfolio: 100_000_00, spending: 5_000_00, people: [{ age: 60, endAge: 63 }],
    model: { type: 'guardrails', band_pct: 20, adjust_pct: 10, floor_pct: 85 } };
  const crash = runCycle(g, [{ year: 1, stocks: -0.4, bonds: -0.4, cpi: 0 }, { year: 2, stocks: -0.4, bonds: -0.4, cpi: 0 }, { year: 3, stocks: 0, bonds: 0, cpi: 0 }]);
  assert.equal(crash.spends[0], 5_000_00);
  assert.equal(crash.spends[1], 4_500_00);
  assert.equal(crash.spends[2], 4_250_00); // 4,050 would be below the 85% floor
  const boom = runCycle(g, [{ year: 1, stocks: 0.5, bonds: 0.5, cpi: 0 }, { year: 2, stocks: 0, bonds: 0, cpi: 0 }, { year: 3, stocks: 0, bonds: 0, cpi: 0 }]);
  assert.equal(boom.spends[1], 5_500_00);
});

test('projectToFI finds the crossing year and coast number', () => {
  const p = projectToFI({ ...base, people: [{ age: 30, endAge: 90 }], portfolio: 0, annualSavings: 100_000_00, spending: 40_000_00 },
    { realReturnBp: 0, swrBp: 400 });
  assert.equal(p.fiNumber, 1_000_000_00);
  assert.equal(p.yearsToFI, 10);
  assert.equal(p.series[10].balance, 1_000_000_00);
  assert.equal(p.series.length, 16); // stops 5 years past FI
  assert.equal(p.coastNumber, 1_000_000_00);
  const grow = projectToFI({ ...base, people: [{ age: 45, endAge: 90 }] }, { realReturnBp: 500, swrBp: 400 });
  assert.equal(grow.yearsToFI, 0);
  assert.ok(grow.coastNumber < grow.fiNumber);
});

test('without taxes, income above spending is invested rather than lost', () => {
  const r = runCycle({ ...base, portfolio: 100_000_00, spending: 10_000_00, people: [{ age: 65, endAge: 67 }],
    incomes: [{ person: 0, startAge: 0, annual: 20_000_00, inflationAdjusted: true, kind: 'none' }] }, flat(2));
  assert.equal(r.endBalance, 120_000_00);
});

test('a pension stops at its owner\'s end age', () => {
  const r = runCycle({ ...base, portfolio: 0, spending: 10_000_00, people: [{ age: 80, endAge: 81 }, { age: 60, endAge: 95 }],
    incomes: [{ person: 0, startAge: 65, annual: 20_000_00, inflationAdjusted: true, kind: 'ordinary' }] }, flat(35));
  // Year 0's $10k surplus covers year 1; with the pension gone, year 2 fails.
  assert.equal(r.failedAt, 2);
});

test('percent-of-portfolio spending has no maximum target', () => {
  const pct = { ...base, portfolio: 100_00, model: { type: 'percent', rate_bp: 400, floor_pct: 0 } };
  assert.equal(solveMaxSpending(pct, flat(30), 0.95), null);
});
