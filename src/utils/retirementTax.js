// Taxes and withdrawals for one retired year of the retirement engine.
//
// The portfolio is four household-level buckets (integer cents, today's dollars):
//   tx / txb  taxable brokerage or cash: value and cost basis
//   tr        Traditional (pre-tax 401(k)/IRA): withdrawals are ordinary income
//   ro / rob  Roth: value and basis (contributions plus conversions)
//   hs        HSA: treated as spent on qualified medical costs, so tax-free
//
// Each retired year the household needs `spend` after tax. Withdrawals follow
// the chosen strategy, and because the tax depends on the withdrawal, the
// year is solved by fixed-point iteration: withdraw enough for spending plus
// last pass's tax, recompute the tax, and repeat until it settles.
//
// Simplifications (documented on the page and in DATA_MODEL.md): every
// bucket holds the same stock/bond mix; no tax drag on dividends while
// invested; ages for penalties and RMDs are the primary person's; the state
// tax is a flat rate on income above the standard deduction, excluding
// Social Security. Before 59½, Roth conversions under 5 years old pay only
// the 10% penalty and Roth earnings pay tax and the penalty.
//
// Cost basis is nominal, so in today's dollars it shrinks with inflation
// every year (growBuckets); inflation-only gains are taxed when sold.

import {
  AGE_65_DEDUCTION,
  BRACKETS,
  CAPITAL_GAINS,
  EARLY_PENALTY,
  NIIT,
  PENALTY_FREE_AGE,
  SS_THRESHOLDS,
  SENIOR_DEDUCTION,
  STANDARD_DEDUCTION,
  FILL_TARGETS,
} from '../data/taxTables.js';

export const BUCKETS = ['tx', 'tr', 'ro', 'hs'];

/** Total value of a bucket set. */
export function bucketTotal(b) {
  return b.tx + b.tr + b.ro + b.hs;
}

function bracketTax(taxable, status) {
  let tax = 0;
  let lower = 0;
  for (const [rate, upper] of BRACKETS[status]) {
    if (taxable <= lower) break;
    tax += (Math.min(taxable, upper) - lower) * rate;
    lower = upper;
  }
  return tax;
}

/** Taxable part of Social Security benefits `ss` given other income (IRS worksheet). */
export function taxableSocialSecurity(ss, otherIncome, status, priceIndex = 1) {
  if (!(ss > 0)) return 0;
  const base = SS_THRESHOLDS[status].base / priceIndex;
  const adjusted = SS_THRESHOLDS[status].adjusted / priceIndex;
  const provisional = otherIncome + ss / 2;
  if (provisional <= base) return 0;
  if (provisional <= adjusted) return Math.min(ss / 2, (provisional - base) / 2);
  return Math.min(0.85 * ss, 0.85 * (provisional - adjusted) + Math.min(ss / 2, (adjusted - base) / 2));
}

/** Standard deduction including the extra amount per person aged 65+. */
export function deduction(status, people65 = 0) {
  return STANDARD_DEDUCTION[status] + AGE_65_DEDUCTION[status] * people65;
}

/**
 * The 2025–2028 senior deduction for `people65` people at this MAGI (cents),
 * or 0 outside those tax years. Each person's $6,000 is reduced by 6% of
 * MAGI above the (unindexed) threshold, so both shrink in real terms.
 */
export function seniorDeduction({ status, people65, magi, calendarYear, priceIndex = 1 }) {
  const s = SENIOR_DEDUCTION;
  if (!(people65 > 0) || calendarYear == null || calendarYear < s.firstYear || calendarYear > s.lastYear) return 0;
  const reduction = s.phaseOutRate * Math.max(0, magi - s.threshold[status] / priceIndex);
  return people65 * Math.max(0, s.amount / priceIndex - reduction);
}

/**
 * Federal + state income tax for one year (cents, rounded).
 * ordinary: wages/pensions/Traditional withdrawals/conversions; gains: realized
 * long-term gains; ss: Social Security benefits received; calendarYear: the
 * tax year (for the temporary senior deduction; omit to leave it out).
 */
export function incomeTax({ ordinary = 0, gains = 0, ss = 0, status = 'single', people65 = 0, stateRate = 0, priceIndex = 1, calendarYear = null }) {
  const taxableSS = taxableSocialSecurity(ss, ordinary + gains, status, priceIndex);
  const ded =
    deduction(status, people65) +
    seniorDeduction({ status, people65, magi: ordinary + gains + taxableSS, calendarYear, priceIndex });
  const ordinaryIncome = ordinary + taxableSS;
  const taxableIncome = Math.max(0, ordinaryIncome + gains - ded);
  const ordinaryTaxable = Math.max(0, ordinaryIncome - ded);
  const gainsTaxable = taxableIncome - ordinaryTaxable;

  const cg = CAPITAL_GAINS[status];
  const atZero = Math.min(gainsTaxable, Math.max(0, cg.zeroTop - ordinaryTaxable));
  const atFifteen = Math.min(gainsTaxable - atZero, Math.max(0, cg.fifteenTop - Math.max(ordinaryTaxable, cg.zeroTop)));
  const atTwenty = gainsTaxable - atZero - atFifteen;
  const magi = ordinary + gains + taxableSS;
  const niit = NIIT.rate * Math.min(gains, Math.max(0, magi - NIIT[status] / priceIndex));

  const federal = bracketTax(ordinaryTaxable, status) + 0.15 * atFifteen + 0.2 * atTwenty + niit;
  const state = stateRate * Math.max(0, ordinary + gains - STANDARD_DEDUCTION[status]);
  return {
    federal: Math.round(federal),
    state: Math.round(state),
    total: Math.round(federal) + Math.round(state),
    taxableSS: Math.round(taxableSS),
    taxableIncome: Math.round(taxableIncome),
  };
}

/** Taxable income ceiling (incl. deduction) a fill/ladder strategy fills to. */
export function fillCeiling(strategy, status, people65) {
  const target = FILL_TARGETS[strategy?.bracket_top] ?? FILL_TARGETS[12];
  return deduction(status, people65) + target.top(status);
}

/**
 * Withdraw `need` cents of cash from the buckets for one year.
 * Returns the draws by tax character plus any unmet shortfall.
 */
function draw(b, need, ctx, taxableSSEst) {
  const avail = { ...b };
  const d = { tr: 0, trPenalized: 0, tx: 0, gains: 0, roFree: 0, roBasis: 0, roConv: 0, roEarn: 0, hs: 0, rmd: 0 };
  let rem = need;
  const early = ctx.age < PENALTY_FREE_AGE;

  const take = (key, amount) => {
    const a = Math.max(0, Math.min(amount, avail[key], rem));
    avail[key] -= a;
    rem -= a;
    return a;
  };
  const takeTraditional = (amount) => {
    const a = take('tr', amount);
    d.tr += a;
    if (early) d.trPenalized += a;
  };
  const takeTaxable = () => {
    if (avail.tx <= 0) return;
    const before = avail.tx;
    const a = take('tx', Infinity);
    const gainShare = before > 0 ? Math.max(0, 1 - avail.txb / before) : 0;
    const g = Math.round(a * gainShare);
    d.tx += a;
    d.gains += g;
    avail.txb = Math.max(0, avail.txb - (a - g));
  };
  const takeHsa = () => { d.hs += take('hs', Infinity); };
  const takeRothFree = () => {
    const a = take('ro', Infinity);
    d.roFree += a;
    avail.rob = Math.max(0, avail.rob - a);
  };

  // Required minimum distribution comes out first, even if it is more than needed.
  if (ctx.rmd > 0) {
    const a = Math.min(avail.tr, ctx.rmd);
    avail.tr -= a;
    rem -= a;
    d.tr += a;
    d.rmd = a;
  }

  if (ctx.strategy?.type === 'fill' && !early) {
    const ordinarySoFar = ctx.income.ordinary + taxableSSEst + d.tr;
    takeTraditional(Math.max(0, ctx.fillTop - ordinarySoFar));
  }
  takeTaxable();
  if (early) {
    // Roth ordering: contributions and seasoned conversions (tax- and
    // penalty-free), then conversions under 5 years old (10% penalty, no
    // tax), then earnings (tax and penalty).
    const unseasoned = Math.max(0, Math.min(ctx.unseasoned, avail.rob));
    const a = take('ro', Math.max(0, avail.rob - unseasoned));
    d.roBasis += a;
    avail.rob -= a;
    takeHsa();
    const c = take('ro', Math.min(unseasoned, avail.rob));
    d.roConv += c;
    avail.rob -= c;
    takeTraditional(Infinity);
    const e = take('ro', Infinity);
    d.roEarn += e;
    avail.rob = Math.max(0, Math.min(avail.rob, avail.ro));
  } else {
    takeTraditional(Infinity);
    takeHsa();
    takeRothFree();
  }
  return { d, avail, short: Math.max(0, rem), surplus: Math.max(0, -rem) };
}

/**
 * Solve one retired year. Returns { buckets, tax, penalty, failed, conversion }.
 *
 * ctx: { age, people65, status, stateRate, priceIndex, spend (after-tax cents),
 *        income: { ss, ordinary, free } (cents received this year),
 *        strategy: { type: 'conventional' | 'fill' | 'ladder', bracket_top },
 *        rmd (cents due this year), unseasoned (Roth conversions < 5 years old) }
 */
export function retiredYear(b, ctx) {
  const incomeCash = ctx.income.ss + ctx.income.ordinary + ctx.income.free;
  const fillTop = fillCeiling(ctx.strategy, ctx.status, ctx.people65);
  const full = { ...ctx, fillTop };

  // Withdraw `need`, then work out the year's tax on it.
  let ssEst = 0;
  const evaluate = (need) => {
    const res = draw(b, need, full, ssEst);
    const ordinary = ctx.income.ordinary + res.d.tr + res.d.roEarn;
    let conversion = 0;
    if (ctx.strategy?.type === 'ladder') {
      conversion = Math.max(0, Math.min(res.avail.tr, Math.round(fillTop - (ordinary + ssEst))));
    }
    const tax = incomeTax({
      ordinary: ordinary + conversion,
      gains: res.d.gains,
      ss: ctx.income.ss,
      status: ctx.status,
      people65: ctx.people65,
      stateRate: ctx.stateRate,
      priceIndex: ctx.priceIndex,
      calendarYear: ctx.calendarYear,
    });
    ssEst = tax.taxableSS;
    const penalty = Math.round(EARLY_PENALTY * (res.d.trPenalized + res.d.roConv + res.d.roEarn));
    const d = res.d;
    const cash = d.tr + d.tx + d.roFree + d.roBasis + d.roConv + d.roEarn + d.hs + incomeCash;
    return { res, conversion, tax, penalty, leftover: cash - ctx.spend - tax.total - penalty };
  };

  // Fixed point: withdraw spending plus last pass's tax. It converges from
  // below at the marginal rate, so stop once it settles to the cent.
  let need = ctx.spend - incomeCash;
  let step = evaluate(need);
  for (let i = 0; i < 60 && step.res.short === 0; i++) {
    const nextNeed = ctx.spend - incomeCash + step.tax.total + step.penalty;
    if (Math.abs(nextNeed - need) < 1) break;
    need = nextNeed;
    step = evaluate(need);
  }
  // If it is still short (very high marginal rates converge slowly), overshoot:
  // the combined marginal rate is far below 70%, so withdrawing the shortfall
  // ÷ 0.3 more always covers it, and the extra is reinvested below.
  for (let i = 0; i < 20 && step.res.short === 0 && step.leftover < 0; i++) {
    need += Math.ceil(-step.leftover / 0.3);
    step = evaluate(need);
  }

  const { res, conversion, tax, penalty, leftover } = step;
  if (res.short > 0 || leftover < 0) {
    return { buckets: { tx: 0, txb: 0, tr: 0, ro: 0, rob: 0, hs: 0 }, tax: tax.total, penalty, failed: true, conversion: 0, unseasonedUsed: 0 };
  }
  const next = { ...res.avail };
  next.tr -= conversion;
  next.ro += conversion;
  next.rob += conversion;
  // An RMD (or income, or an overshoot) beyond what was spent and taxed is reinvested in taxable.
  if (leftover > 0) {
    next.tx += leftover;
    next.txb += leftover;
  }
  for (const k of Object.keys(next)) next[k] = Math.max(0, Math.round(next[k]));
  return { buckets: next, tax: tax.total, penalty, failed: false, conversion, unseasonedUsed: res.d.roConv };
}

/** Add one year's savings to the buckets by `mix` ({ tx, tr, ro, hs } fractions summing to 1). */
export function contribute(b, amount, mix) {
  if (!(amount > 0)) return b;
  const next = { ...b };
  let used = 0;
  const keys = BUCKETS.filter((k) => mix[k] > 0);
  keys.forEach((k, i) => {
    const a = i === keys.length - 1 ? amount - used : Math.round(amount * mix[k]);
    used += a;
    next[k] += a;
    if (k === 'tx') next.txb += a;
    if (k === 'ro') next.rob += a;
  });
  return next;
}

/**
 * Grow every bucket by the real return `r`. Basis is a fixed nominal amount,
 * so in today's dollars it shrinks by the year's inflation `cpi`.
 */
export function growBuckets(b, r, cpi = 0) {
  return {
    tx: Math.max(0, Math.round(b.tx * (1 + r))),
    txb: Math.round(b.txb / (1 + cpi)),
    tr: Math.max(0, Math.round(b.tr * (1 + r))),
    ro: Math.max(0, Math.round(b.ro * (1 + r))),
    rob: Math.round(b.rob / (1 + cpi)),
    hs: Math.max(0, Math.round(b.hs * (1 + r))),
  };
}
