// Pure retirement / financial-independence engine for the Retirement page.
//
// Two views of the same plan:
//  - projectToFI: a single deterministic path at a fixed real return, used for
//    "when do I reach my FI number?" and Coast FI.
//  - runHistorical: FIRECalc-style backtest. The plan (saving years, then
//    drawdown years) is replayed against every complete run of actual market
//    history ("cycle"), and success is the share of cycles that never run out.
//
// Everything is in real terms (today's dollars) and integer cents; balances
// are rounded to whole cents after every step. Each year: withdrawals (or
// savings) happen at the start of the year, then the rebalanced portfolio
// earns that year's return.
//
// Engine inputs (already resolved from the saved plan, see retirementPlan.js):
//   {
//     people: [{ age, endAge }],           // [me] or [me, partner]
//     portfolio,                           // cents now
//     annualSavings,                       // cents added each year before retirement
//     yearsToRetire,                       // whole years from now (0 = retired now)
//     spending,                            // after-tax annual spending in retirement (cents)
//     model: { type: 'constant' }
//          | { type: 'percent', rate_bp, floor_pct }
//          | { type: 'guardrails', band_pct, adjust_pct, floor_pct },
//     incomes: [{ person, startAge, annual, inflationAdjusted, kind }],
//              // kind: 'social_security' | 'ordinary' (taxable pension) | 'none'
//     stockPct,                            // 0–100
//     expenseBp,                           // annual fund fees, basis points
//
//     // Optional taxes (see retirementTax.js). Without `tax` the portfolio is
//     // one untaxed pot and spending is withdrawn directly.
//     startYear,                           // calendar year of plan year 0 (tax rules that expire)
//     tax: { status: 'single' | 'mfj', stateRate, rmdAge,
//            strategy: { type: 'conventional' | 'fill' | 'ladder', bracket_top } },
//     buckets: { tx, txb, tr, ro, rob, hs },  // portfolio split by tax treatment
//     mix: { tx, tr, ro, hs },               // where savings go (fractions)
//   }

import { rmdDivisor } from "../data/taxTables.js";
import { bucketTotal, contribute, growBuckets, retiredYear } from "./retirementTax.js";

const clampInt = (n, lo, hi) => Math.min(hi, Math.max(lo, Math.round(n)));

/** Number of simulated years: until the last person reaches their end age. */
export function horizonYears(inputs) {
  const people = inputs.people?.length ? inputs.people : [{ age: 0, endAge: 1 }];
  return Math.max(1, ...people.map((p) => Math.round(p.endAge - p.age)));
}

/** Portfolio that supports `spending` at a withdrawal rate of `swrBp` (basis points). */
export function fiNumber(spending, swrBp) {
  if (!(swrBp > 0)) return 0;
  return Math.round((Math.max(0, spending) * 10000) / swrBp);
}

/** Whether person `i` is still alive in plan year `t` (the plan runs to their end age). */
export function aliveAt(inputs, i, t) {
  const p = inputs.people?.[i];
  return Boolean(p) && p.age + t < p.endAge;
}

/**
 * Real income (cents) in plan year `t` from the streams that have started,
 * split by tax character. Streams that are not inflation-adjusted lose value
 * with `priceIndex` (cumulative inflation since the plan began; 1 at year 0).
 *
 * A stream stops when its owner reaches their end age. Social Security
 * continues as a survivor benefit: from 60, the surviving partner receives
 * the larger of their own benefit and the deceased partner's.
 */
export function incomeParts(inputs, t, priceIndex = 1) {
  const parts = { ss: 0, ordinary: 0, free: 0 };
  const people = inputs.people ?? [];
  const ownSS = people.map(() => 0);
  const deceasedSS = people.map(() => 0);
  for (const s of inputs.incomes ?? []) {
    const i = s.person ?? 0;
    const person = people[i];
    if (!person) continue;
    const amount = s.inflationAdjusted === false ? s.annual / priceIndex : s.annual;
    const alive = aliveAt(inputs, i, t);
    if (s.kind === "ordinary" || s.kind === "none") {
      if (alive && person.age + t >= s.startAge) parts[s.kind === "ordinary" ? "ordinary" : "free"] += amount;
    } else if (alive) {
      if (person.age + t >= s.startAge) ownSS[i] += amount;
    } else if (s.startAge < person.endAge) {
      deceasedSS[i] += amount;
    }
  }
  people.forEach((p, i) => {
    if (!aliveAt(inputs, i, t)) return;
    const survivorOf = people.findIndex((_, j) => j !== i && deceasedSS[j] > 0);
    parts.ss += survivorOf >= 0 && p.age + t >= 60 ? Math.max(ownSS[i], deceasedSS[survivorOf]) : ownSS[i];
  });
  parts.ss = Math.round(parts.ss);
  parts.ordinary = Math.round(parts.ordinary);
  parts.free = Math.round(parts.free);
  return parts;
}

/**
 * Tax situation of plan year `t`: the age that governs penalties and RMDs
 * (the first person still alive), the filing status (single once a partner
 * has died), the number of living people aged 65+, and the calendar year.
 */
export function householdAt(inputs, t) {
  const alive = (inputs.people ?? []).map((p, i) => (aliveAt(inputs, i, t) ? p.age + t : null)).filter((a) => a != null);
  const status = inputs.tax?.status === "mfj" && alive.length > 1 ? "mfj" : "single";
  const ages = status === "mfj" ? alive : alive.slice(0, 1);
  return {
    age: alive[0] ?? (inputs.people?.[0]?.age ?? 0) + t,
    status,
    people65: ages.filter((a) => a >= 65).length,
    calendarYear: inputs.startYear == null ? null : inputs.startYear + t,
  };
}

/** Required minimum distribution (cents) due at `age` on a Traditional balance. */
export function rmdDue(inputs, age, traditional) {
  if (!(traditional > 0) || age < (inputs.tax?.rmdAge ?? 75)) return 0;
  const divisor = rmdDivisor(age);
  return divisor ? Math.round(traditional / divisor) : 0;
}

/** Total real income (cents) in plan year `t`. */
export function incomeAt(inputs, t, priceIndex = 1) {
  const p = incomeParts(inputs, t, priceIndex);
  return p.ss + p.ordinary + p.free;
}

function portfolioReturn(inputs, row) {
  const w = clampInt(inputs.stockPct ?? 75, 0, 100) / 100;
  return w * row.stocks + (1 - w) * row.bonds - (inputs.expenseBp ?? 0) / 10000;
}

const taxed = (inputs) => Boolean(inputs.tax && inputs.buckets);

function initialBuckets(inputs) {
  const b = inputs.buckets;
  return { tx: b.tx ?? 0, txb: b.txb ?? 0, tr: b.tr ?? 0, ro: b.ro ?? 0, rob: b.rob ?? 0, hs: b.hs ?? 0 };
}

/**
 * One cycle of the plan against `rows` (one market year per plan year;
 * rows.length must be at least horizonYears(inputs)).
 *
 * Returns { balances, spends, taxes, failedAt, endBalance, minSpend, totalTax }:
 *  - balances[t]: balance at the start of year t, before that year's cash
 *    flow (balances[horizon] is the ending balance); 0 after a failure.
 *  - spends[t]: after-tax spending in retirement year t (null while saving).
 *  - taxes[t]: income tax plus early-withdrawal penalty paid in year t.
 *  - failedAt: first year whose spending (and its tax) could not be covered.
 *  - minSpend: lowest yearly spending in retirement (matters for the
 *    percent and guardrails models, which cut spending instead of failing).
 */
export function runCycle(inputs, rows) {
  const n = horizonYears(inputs);
  const retireAt = clampInt(inputs.yearsToRetire ?? 0, 0, n);
  const model = inputs.model ?? { type: "constant" };
  const target = Math.max(0, inputs.spending ?? 0);
  const balances = new Array(n + 1).fill(0);
  const spends = new Array(n).fill(null);
  const taxes = new Array(n).fill(0);
  const withTax = taxed(inputs);
  let buckets = withTax ? initialBuckets(inputs) : null;
  let balance = withTax ? bucketTotal(buckets) : Math.max(0, Math.round(inputs.portfolio ?? 0));
  const conversions = []; // Roth ladder: conversion amount by year, for the 5-year rule
  let priceIndex = 1;
  let failedAt = null;
  let minSpend = null;
  let prevSpend = target;
  let initialRate = null; // guardrails: first-year portfolio withdrawal rate
  let totalTax = 0;

  for (let t = 0; t < n; t++) {
    balances[t] = balance;
    const row = rows[t];
    const r = portfolioReturn(inputs, row);
    if (failedAt == null) {
      if (t < retireAt) {
        const savings = Math.max(0, Math.round(inputs.annualSavings ?? 0));
        if (withTax) buckets = contribute(buckets, savings, inputs.mix ?? { tx: 1 });
        else balance += savings;
      } else {
        const parts = incomeParts(inputs, t, priceIndex);
        const income = parts.ss + parts.ordinary + parts.free;
        let spend = target;
        if (model.type === "percent") {
          const rate = (model.rate_bp ?? 400) / 10000;
          const floor = Math.round((target * (model.floor_pct ?? 0)) / 100);
          spend = Math.max(Math.round(balance * rate) + income, floor);
        } else if (model.type === "guardrails") {
          spend = t === retireAt ? target : prevSpend;
          const rateNow = balance > 0 ? Math.max(0, spend - income) / balance : Infinity;
          if (initialRate == null) {
            initialRate = rateNow;
          } else if (initialRate > 0 && Number.isFinite(rateNow)) {
            const band = (model.band_pct ?? 20) / 100;
            const adjust = (model.adjust_pct ?? 10) / 100;
            if (rateNow > initialRate * (1 + band)) spend = Math.round(spend * (1 - adjust));
            else if (rateNow < initialRate * (1 - band)) spend = Math.round(spend * (1 + adjust));
            // Cuts stop at the floor; below it the plan fails rather than shrink forever.
            spend = Math.max(spend, Math.round((target * (model.floor_pct ?? 0)) / 100));
          }
          prevSpend = spend;
        }
        spends[t] = spend;
        minSpend = minSpend == null ? spend : Math.min(minSpend, spend);

        if (withTax) {
          const hh = householdAt(inputs, t);
          const unseasoned = conversions.reduce((sum, c) => (t - c.t < 5 ? sum + c.amount : sum), 0);
          const year = retiredYear(buckets, {
            age: hh.age,
            people65: hh.people65,
            status: hh.status,
            calendarYear: hh.calendarYear,
            stateRate: inputs.tax.stateRate ?? 0,
            priceIndex,
            spend,
            income: parts,
            strategy: inputs.tax.strategy,
            rmd: rmdDue(inputs, hh.age, buckets.tr),
            unseasoned,
          });
          taxes[t] = year.tax + year.penalty;
          if (year.failed) {
            failedAt = t;
            buckets = year.buckets;
          } else {
            totalTax += taxes[t];
            buckets = year.buckets;
            // Conversions withdrawn early come out oldest first.
            let used = year.unseasonedUsed;
            for (const c of conversions) {
              if (used <= 0) break;
              if (t - c.t >= 5) continue;
              const take = Math.min(c.amount, used);
              c.amount -= take;
              used -= take;
            }
            if (year.conversion > 0) conversions.push({ t, amount: year.conversion });
          }
        } else {
          // Negative when income exceeds spending: the surplus is invested.
          const withdrawal = spend - income;
          if (withdrawal > balance) {
            failedAt = t;
            balance = 0;
          } else {
            balance -= withdrawal;
          }
        }
      }
      if (failedAt == null) {
        if (withTax) {
          const cpi = row?.cpi ?? 0;
          buckets = growBuckets(buckets, r, cpi);
          // Conversion amounts are nominal too.
          for (const c of conversions) c.amount = Math.round(c.amount / (1 + cpi));
          balance = bucketTotal(buckets);
        } else {
          balance = Math.max(0, Math.round(balance * (1 + r)));
        }
      } else {
        balance = 0;
      }
    }
    priceIndex *= 1 + (row?.cpi ?? 0);
  }
  balances[n] = balance;
  return { balances, spends, taxes, failedAt, endBalance: balance, minSpend, totalTax, buckets };
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

/**
 * Backtest the plan over every complete historical cycle in `data`
 * (rows of { year, stocks, bonds, cpi }, oldest first).
 *
 * Returns null when the plan is longer than the history. Otherwise:
 *   { cycles, successes, successRate (0–1), horizon, retireAt,
 *     series: [{ t, p10, p50, p90, worst }]   // balance at start of year t
 *     worstStartYear, medianEnd, minEnd, lowestSpend,
 *     cycleResults: [{ startYear, failedAt, endBalance, balances }] }
 */
export function runHistorical(inputs, data, { keepCycles = true } = {}) {
  const n = horizonYears(inputs);
  const count = data.length - n + 1;
  if (count < 1) return null;
  const results = [];
  for (let i = 0; i < count; i++) {
    const r = runCycle(inputs, data.slice(i, i + n));
    results.push({ startYear: data[i].year, ...r });
  }
  const successes = results.filter((r) => r.failedAt == null).length;
  // Worst: the earliest failure, else the lowest ending balance.
  const worst = results.reduce((a, b) => {
    const fa = a.failedAt ?? Infinity;
    const fb = b.failedAt ?? Infinity;
    if (fa !== fb) return fb < fa ? b : a;
    return b.endBalance < a.endBalance ? b : a;
  });
  const series = [];
  for (let t = 0; t <= n; t++) {
    const col = results.map((r) => r.balances[t]).sort((a, b) => a - b);
    series.push({ t, p10: percentile(col, 0.1), p50: percentile(col, 0.5), p90: percentile(col, 0.9), worst: worst.balances[t] });
  }
  const ends = results.map((r) => r.endBalance).sort((a, b) => a - b);
  const spendMins = results.map((r) => r.minSpend).filter((v) => v != null);
  const retireAt = clampInt(inputs.yearsToRetire ?? 0, 0, n);
  const median = (values) => percentile([...values].sort((a, b) => a - b), 0.5);
  const tax = taxed(inputs)
    ? {
        firstYear: median(results.map((r) => r.taxes[retireAt] ?? 0)),
        lifetime: median(results.map((r) => r.totalTax)),
        // Median tax by plan year, for the chart.
        byYear: Array.from({ length: n }, (_, t) => (t < retireAt ? 0 : median(results.map((r) => r.taxes[t])))),
      }
    : null;
  return {
    cycles: results.length,
    successes,
    successRate: successes / results.length,
    horizon: n,
    retireAt,
    series,
    tax,
    worstStartYear: worst.startYear,
    medianEnd: percentile(ends, 0.5),
    minEnd: ends[0],
    lowestSpend: spendMins.length ? Math.min(...spendMins) : null,
    cycleResults: keepCycles
      ? results.map(({ startYear, failedAt, endBalance, balances }) => ({ startYear, failedAt, endBalance, balances }))
      : [],
  };
}

const successRate = (inputs, data) => runHistorical(inputs, data, { keepCycles: false })?.successRate ?? 0;

/**
 * Highest annual spending (to the nearest $100) whose historical success rate
 * is at least `target` (0–1). Returns 0 when even no spending fails, and null
 * when the history is too short or no maximum exists (percent-of-portfolio
 * spending, or success that doesn't depend on spending).
 */
export function solveMaxSpending(inputs, data, target) {
  if (data.length < horizonYears(inputs)) return null;
  // Percent-of-portfolio spending is set by the balance, not the target, so
  // there is no maximum target to find.
  if (inputs.model?.type === "percent") return null;
  const STEP = 100_00;
  const CAP = 1_000_000_000_00;
  const ok = (spending) => successRate({ ...inputs, spending }, data) >= target;
  if (!ok(0)) return 0;
  let lo = 0;
  let hi = 10_000_00;
  while (ok(hi)) {
    // Success that never depends on spending means there is no maximum.
    if (hi >= CAP) return null;
    lo = hi;
    hi *= 2;
  }
  while (hi - lo > STEP) {
    const mid = Math.round((lo + hi) / 2 / STEP) * STEP;
    if (mid <= lo || mid >= hi) break;
    if (ok(mid)) lo = mid;
    else hi = mid;
  }
  return Math.floor(lo / STEP) * STEP;
}

/**
 * Earliest whole year from now at which retiring reaches `target` success.
 * Returns { yearsToRetire, successRate } or null if none before the first
 * person's end age (or the history is too short).
 */
export function earliestRetirement(inputs, data, target) {
  const n = horizonYears(inputs);
  if (data.length < n) return null;
  const me = inputs.people?.[0];
  const last = me ? Math.max(0, Math.round(me.endAge - me.age) - 1) : n - 1;
  for (let k = 0; k <= last; k++) {
    const rate = successRate({ ...inputs, yearsToRetire: k }, data);
    if (rate >= target) return { yearsToRetire: k, successRate: rate };
  }
  return null;
}

/**
 * Deterministic path at a fixed real return (`realReturnBp`, before fees),
 * saving every year until the portfolio reaches the FI number for
 * `inputs.spending` at `swrBp`.
 *
 * Returns { fiNumber, yearsToFI (null if not within the horizon), series:
 * [{ t, balance }], coastNumber, coastAge } where coastNumber is what you'd
 * need today to reach the FI number by `coastAge` with no further savings.
 */
export function projectToFI(inputs, { realReturnBp, swrBp, coastAge = 65 }) {
  const fi = taxedFiNumber(inputs, swrBp);
  const target = fi.fiNumber;
  const r = (realReturnBp - (inputs.expenseBp ?? 0)) / 10000;
  const n = horizonYears(inputs);
  const series = [];
  let balance = Math.max(0, Math.round(inputs.portfolio ?? 0));
  let yearsToFI = null;
  for (let t = 0; t <= n; t++) {
    series.push({ t, balance });
    if (yearsToFI == null && balance >= target) yearsToFI = t;
    if (yearsToFI != null && t >= yearsToFI + 5) break;
    balance = Math.round((balance + Math.max(0, inputs.annualSavings ?? 0)) * (1 + r));
  }
  const me = inputs.people?.[0];
  const yearsToCoast = me ? Math.max(0, coastAge - me.age) : 0;
  const coastNumber = Math.round(target / Math.pow(1 + r, yearsToCoast));
  return { fiNumber: target, taxAtFI: fi.tax, yearsToFI, series, coastNumber, coastAge };
}

/**
 * FI number that also covers the first retired year's taxes: spending plus
 * the tax on withdrawing it from a portfolio of this size and mix, divided by
 * the withdrawal rate. Without tax settings it is spending ÷ rate.
 * Returns { fiNumber, tax } (tax: first-year tax + penalty at that size).
 */
export function taxedFiNumber(inputs, swrBp) {
  let target = fiNumber(inputs.spending, swrBp);
  if (!taxed(inputs) || target <= 0) return { fiNumber: target, tax: 0 };
  const b = initialBuckets(inputs);
  const total = bucketTotal(b);
  const mix = inputs.mix ?? { tx: 1, tr: 0, ro: 0, hs: 0 };
  const share = (k) => (total > 0 ? b[k] / total : mix[k] ?? 0);
  const t = Math.max(0, inputs.yearsToRetire ?? 0);
  const hh = householdAt(inputs, t);
  let tax = 0;
  for (let i = 0; i < 4; i++) {
    const scaled = {
      tx: target * share("tx"),
      txb: total > 0 ? (target * share("tx") * (b.tx > 0 ? b.txb / b.tx : 1)) : target * share("tx"),
      tr: target * share("tr"),
      ro: target * share("ro"),
      rob: total > 0 ? target * share("ro") * (b.ro > 0 ? b.rob / b.ro : 1) : target * share("ro"),
      hs: target * share("hs"),
    };
    const year = retiredYear(scaled, {
      age: hh.age,
      people65: hh.people65,
      status: hh.status,
      calendarYear: hh.calendarYear,
      stateRate: inputs.tax.stateRate ?? 0,
      priceIndex: 1,
      spend: inputs.spending,
      income: incomeParts(inputs, t),
      // Conversions are optional extra tax, not a cost of spending.
      strategy: inputs.tax.strategy?.type === "ladder" ? { type: "conventional" } : inputs.tax.strategy,
      rmd: rmdDue(inputs, hh.age, scaled.tr),
      unseasoned: 0,
    });
    tax = year.tax + year.penalty;
    const next = fiNumber(inputs.spending + tax, swrBp);
    if (Math.abs(next - target) < 100_00) {
      target = next;
      break;
    }
    target = next;
  }
  return { fiNumber: target, tax };
}
