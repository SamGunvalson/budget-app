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
// earns that year's return. No imports, so it is cheap to unit test.
//
// Engine inputs (already resolved from the saved plan, see retirementPlan.js):
//   {
//     people: [{ age, endAge }],           // [me] or [me, partner]
//     portfolio,                           // cents now
//     annualSavings,                       // cents added each year before retirement
//     yearsToRetire,                       // whole years from now (0 = retired now)
//     spending,                            // target annual spending in retirement (cents)
//     model: { type: 'constant' }
//          | { type: 'percent', rate_bp, floor_pct }
//          | { type: 'guardrails', band_pct, adjust_pct, floor_pct },
//     incomes: [{ person, startAge, annual, inflationAdjusted }],
//     stockPct,                            // 0–100
//     expenseBp,                           // annual fund fees, basis points
//   }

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

/**
 * Real income (cents) in plan year `t` from the streams that have started.
 * Streams that are not inflation-adjusted lose value with `priceIndex`
 * (cumulative inflation since the plan began; 1 at year 0).
 */
export function incomeAt(inputs, t, priceIndex = 1) {
  let total = 0;
  for (const s of inputs.incomes ?? []) {
    const person = inputs.people?.[s.person ?? 0];
    if (!person || person.age + t < s.startAge) continue;
    total += s.inflationAdjusted === false ? s.annual / priceIndex : s.annual;
  }
  return Math.round(total);
}

function portfolioReturn(inputs, row) {
  const w = clampInt(inputs.stockPct ?? 75, 0, 100) / 100;
  return w * row.stocks + (1 - w) * row.bonds - (inputs.expenseBp ?? 0) / 10000;
}

/**
 * One cycle of the plan against `rows` (one market year per plan year;
 * rows.length must be at least horizonYears(inputs)).
 *
 * Returns { balances, spends, failedAt, endBalance, minSpend }:
 *  - balances[t]: balance at the start of year t, before that year's cash
 *    flow (balances[horizon] is the ending balance); 0 after a failure.
 *  - spends[t]: total real spending in retirement year t (null while saving).
 *  - failedAt: first year whose withdrawal the portfolio could not cover.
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
  let balance = Math.max(0, Math.round(inputs.portfolio ?? 0));
  let priceIndex = 1;
  let failedAt = null;
  let minSpend = null;
  let prevSpend = target;
  let initialRate = null; // guardrails: first-year portfolio withdrawal rate

  for (let t = 0; t < n; t++) {
    balances[t] = balance;
    const row = rows[t];
    if (failedAt == null) {
      if (t < retireAt) {
        balance += Math.max(0, Math.round(inputs.annualSavings ?? 0));
      } else {
        const income = incomeAt(inputs, t, priceIndex);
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
        const withdrawal = Math.max(0, spend - income);
        if (withdrawal > balance) {
          failedAt = t;
          balance = 0;
        } else {
          balance -= withdrawal;
        }
      }
      if (failedAt == null) balance = Math.max(0, Math.round(balance * (1 + portfolioReturn(inputs, row))));
    }
    priceIndex *= 1 + (row?.cpi ?? 0);
  }
  balances[n] = balance;
  return { balances, spends, failedAt, endBalance: balance, minSpend };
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
  return {
    cycles: results.length,
    successes,
    successRate: successes / results.length,
    horizon: n,
    retireAt: clampInt(inputs.yearsToRetire ?? 0, 0, n),
    series,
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
 * is at least `target` (0–1). Returns 0 when even no spending fails (it can't
 * with a non-negative portfolio) or null when the history is too short.
 */
export function solveMaxSpending(inputs, data, target) {
  if (data.length < horizonYears(inputs)) return null;
  const STEP = 100_00;
  const ok = (spending) => successRate({ ...inputs, spending }, data) >= target;
  if (!ok(0)) return 0;
  let lo = 0;
  let hi = 10_000_00;
  while (ok(hi) && hi < 1_000_000_000_00) {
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
  const target = fiNumber(inputs.spending, swrBp);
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
  return { fiNumber: target, yearsToFI, series, coastNumber, coastAge };
}
