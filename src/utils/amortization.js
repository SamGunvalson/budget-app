// Pure fixed-rate mortgage engine for the Accounts → Home tab.
//
// Everything is integer cents. Rates are stored as thousandths of a percent
// (6.125% → 6125) so common mortgage rates stay integers. Dates are
// YYYY-MM-DD strings handled with calendar arithmetic only (no time zones).
// No imports, so it is cheap to unit test.
//
// Two schedules are built from the same loan terms:
//   - contract:  the original amortization, no extra payments or checkpoints.
//   - projected: extra principal (recurring + one-off) applied, re-anchored at
//                each statement balance checkpoint so drift never accumulates.
// The Home tab compares them for payoff date, months saved and interest saved.
//
// PMI follows the Homeowners Protection Act: it cancels automatically once the
// ORIGINAL schedule reaches 78% of the original value, and the borrower can
// request removal once the ACTUAL balance reaches 80%.

export const PMI_AUTO_LTV_PCT = 78;
export const PMI_REQUEST_LTV_PCT = 80;
/** Safety stop for loans that never amortize (e.g. a P&I override below interest). */
export const MAX_SCHEDULE_MONTHS = 600;

// ── Date helpers ────────────────────────────────────────────────────────────

const pad = (n) => String(n).padStart(2, "0");

function dateParts(dateStr) {
  return [Number(dateStr.slice(0, 4)), Number(dateStr.slice(5, 7)), Number(dateStr.slice(8, 10))];
}

/** `dateStr` plus `n` calendar months, keeping its day clamped to the month's end. */
export function addMonths(dateStr, n) {
  const [y, m, d] = dateParts(dateStr);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = total - ny * 12 + 1;
  const dim = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${pad(nm)}-${pad(Math.min(d, dim))}`;
}

/** Whole calendar months from `a` to `b` (positive when `b` is later). */
export function monthsBetween(a, b) {
  const [ay, am] = dateParts(a);
  const [by, bm] = dateParts(b);
  return (by - ay) * 12 + (bm - am);
}

const byDate = (a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

// ── Payment math ────────────────────────────────────────────────────────────

/** Monthly interest rate as a fraction, from thousandths of a percent. */
export function monthlyRate(rateMilli) {
  return (Number(rateMilli) || 0) / 100000 / 12;
}

/**
 * Standard monthly principal & interest payment, rounded to the cent.
 * A zero-rate loan rounds up so the final payment is the (smaller) remainder.
 */
export function computeMonthlyPI(principal, rateMilli, termMonths) {
  if (!(principal > 0) || !(termMonths > 0)) return 0;
  const r = monthlyRate(rateMilli);
  if (r === 0) return Math.ceil(principal / termMonths);
  return Math.round((principal * r) / (1 - Math.pow(1 + r, -termMonths)));
}

/** The P&I actually charged: the statement override when set, else computed. */
export function scheduledPI(mortgage) {
  if (mortgage?.monthly_pi_override > 0) return mortgage.monthly_pi_override;
  return computeMonthlyPI(mortgage?.original_principal, mortgage?.annual_rate_milli, mortgage?.term_months);
}

/**
 * Month `month1` (1–12)'s share of an annual amount. Shares differ by at most
 * a cent and the twelve of them always add back up to `annual` exactly.
 */
export function monthlyShare(annual, month1) {
  const a = Math.max(0, Math.round(Number(annual) || 0));
  return Math.floor((a * month1) / 12) - Math.floor((a * (month1 - 1)) / 12);
}

/**
 * The cost entry in effect on `dateStr`: the newest one on or before it, or the
 * earliest one for dates before any entry (so history uses the first known
 * costs instead of zero). Null when there are no entries.
 */
export function costsAt(costs, dateStr) {
  if (!costs?.length) return null;
  const sorted = [...costs].sort((a, b) => (a.effective_date < b.effective_date ? -1 : 1));
  let found = sorted[0];
  for (const c of sorted) {
    if (c.effective_date <= dateStr) found = c;
    else break;
  }
  return found;
}

/** Average monthly tax + insurance + HOA for a cost entry (no PMI). */
export function monthlyHoldingCost(cost) {
  if (!cost) return 0;
  return (
    Math.round((Number(cost.property_tax_annual) || 0) / 12) +
    Math.round((Number(cost.insurance_annual) || 0) / 12) +
    (Number(cost.hoa_monthly) || 0)
  );
}

// ── Schedule ────────────────────────────────────────────────────────────────

/**
 * Build a monthly amortization schedule.
 *
 * @param {object} mortgage  Loan terms (see homeTracking.js for the shape).
 * @param {object} [opts]
 * @param {boolean} [opts.extras=true]        Apply recurring + one-off extra principal.
 * @param {boolean} [opts.checkpoints=true]   Re-anchor at statement balances.
 * @param {number}  [opts.additionalMonthly=0] What-if extra principal per month…
 * @param {string}  [opts.additionalFrom]      …on payments dated after this date.
 * @returns {{ rows: Array<{index, date, interest, principal, extra, payment, balance, anchored}>,
 *             startBalance: number, pi: number, paidOff: boolean }}
 *   `payment` is the scheduled P&I actually paid (interest + principal);
 *   `extra` is additional principal; `balance` is what is owed afterwards.
 */
export function buildSchedule(mortgage, opts = {}) {
  const { extras = true, checkpoints = true, additionalMonthly = 0, additionalFrom = null } = opts;
  const first = mortgage?.first_payment_date;
  const term = Number(mortgage?.term_months) || 0;
  const pi = scheduledPI(mortgage);
  let balance = Math.max(0, Number(mortgage?.original_principal) || 0);
  if (!first || term <= 0 || balance <= 0 || pi <= 0) {
    return { rows: [], startBalance: balance, pi, paidOff: false };
  }

  const r = monthlyRate(mortgage.annual_rate_milli);
  const cps = checkpoints ? [...(mortgage.balance_checkpoints ?? [])].sort(byDate) : [];
  const oneOffs = extras ? [...(mortgage.extra_payments ?? [])].sort(byDate) : [];
  const recurringExtra = extras ? Math.max(0, Number(mortgage.extra_monthly) || 0) : 0;
  const recurringFrom = mortgage.extra_monthly_start || first;
  const whatIf = Math.max(0, Number(additionalMonthly) || 0);

  // A statement balance from before the first payment sets the starting point.
  let cpIdx = 0;
  while (cpIdx < cps.length && cps[cpIdx].date < first) {
    balance = Math.max(0, cps[cpIdx].balance);
    cpIdx += 1;
  }
  const startBalance = balance;

  const rows = [];
  let exIdx = 0;
  for (let k = 0; balance > 0 && k < MAX_SCHEDULE_MONTHS; k += 1) {
    const date = addMonths(first, k);
    const nextDate = addMonths(first, k + 1);
    const interest = Math.round(balance * r);
    let principal = Math.min(Math.max(0, pi - interest), balance);
    // Final scheduled payment absorbs the few cents left by rounding.
    if (k >= term - 1 && balance - principal > 0 && balance - principal < pi) principal = balance;
    balance -= principal;

    let extra = 0;
    if (recurringExtra && date >= recurringFrom) extra += recurringExtra;
    if (whatIf && additionalFrom && date > additionalFrom) extra += whatIf;
    // One-off payments dated in this payment's period (or before the first).
    while (exIdx < oneOffs.length && oneOffs[exIdx].date < nextDate) {
      extra += Math.max(0, Number(oneOffs[exIdx].amount) || 0);
      exIdx += 1;
    }
    extra = Math.min(extra, balance);
    balance -= extra;

    // A statement balance dated in this period replaces the computed one.
    let anchored = false;
    while (cpIdx < cps.length && cps[cpIdx].date < nextDate) {
      balance = Math.max(0, cps[cpIdx].balance);
      anchored = true;
      cpIdx += 1;
    }

    rows.push({ index: k + 1, date, interest, principal, extra, payment: interest + principal, balance, anchored });
  }

  return { rows, startBalance, pi, paidOff: balance === 0 };
}

// ── Projection for the Home tab ─────────────────────────────────────────────

const sum = (rows, key) => rows.reduce((s, row) => s + row[key], 0);

/** First row whose balance is at or below `pct`% of `value`. */
function firstAtLtv(rows, value, pct) {
  if (!(value > 0)) return null;
  return rows.find((row) => row.balance * 100 <= value * pct) ?? null;
}

/** Latest valuation on or before `dateStr`, falling back to the purchase price. */
export function valueAt(home, dateStr) {
  let value = null;
  if (home?.purchase_price > 0 && (!home.purchase_date || home.purchase_date <= dateStr)) {
    value = home.purchase_price;
  }
  for (const v of [...(home?.valuations ?? [])].sort(byDate)) {
    if (v.date <= dateStr) value = v.value;
    else break;
  }
  return value;
}

/**
 * Everything the Home tab shows for one home, as of `today`.
 *
 * @param {object} home
 * @param {{ today: string, additionalMonthly?: number }} opts
 */
export function buildHomeProjection(home, { today, additionalMonthly = 0 }) {
  const mortgage = home?.mortgage ?? null;
  const currentValue = valueAt(home, today);
  const latestCost = costsAt(home?.costs, today);
  const base = {
    currentValue,
    currentCost: latestCost,
    holdingMonthly: monthlyHoldingCost(latestCost),
  };

  if (!mortgage) {
    return {
      ...base,
      hasMortgage: false,
      currentBalance: 0,
      equity: currentValue,
      ltvPct: currentValue ? 0 : null,
      rows: [],
      contractRows: [],
      series: [],
    };
  }

  const contract = buildSchedule(mortgage, { extras: false, checkpoints: false });
  const projected = buildSchedule(mortgage, { additionalMonthly, additionalFrom: today });
  const rows = projected.rows;
  const original = home.purchase_price > 0 ? home.purchase_price : null;

  // PMI: automatic end on the original schedule, earlier removal on request.
  const hasPmi = (home.costs ?? []).some((c) => c.pmi_monthly > 0);
  const pmiAutoRow = hasPmi ? firstAtLtv(contract.rows, original, PMI_AUTO_LTV_PCT) : null;
  const pmiRequestRow = hasPmi ? firstAtLtv(rows, original, PMI_REQUEST_LTV_PCT) : null;
  const pmiAutoEndDate = pmiAutoRow?.date ?? null;
  // PMI is charged through the payment that reaches 78%, then stops.
  const pmiActive = (date) => hasPmi && (!pmiAutoEndDate || date <= pmiAutoEndDate);

  const fullRows = rows.map((row) => {
    const cost = costsAt(home.costs, row.date);
    const month1 = Number(row.date.slice(5, 7));
    const tax = monthlyShare(cost?.property_tax_annual, month1);
    const insurance = monthlyShare(cost?.insurance_annual, month1);
    const pmi = pmiActive(row.date) ? Math.max(0, Number(cost?.pmi_monthly) || 0) : 0;
    const hoa = Math.max(0, Number(cost?.hoa_monthly) || 0);
    return { ...row, tax, insurance, pmi, hoa, total: row.payment + row.extra + tax + insurance + pmi + hoa };
  });

  // Today: payments dated on or before today count as made.
  let todayIdx = -1;
  for (let i = 0; i < fullRows.length && fullRows[i].date <= today; i += 1) todayIdx = i;
  const currentBalance = todayIdx >= 0 ? fullRows[todayIdx].balance : projected.startBalance;
  const nextPayment = fullRows[todayIdx + 1] ?? null;
  const past = fullRows.slice(0, todayIdx + 1);
  const future = fullRows.slice(todayIdx + 1);

  const payoffDate = projected.paidOff ? rows.at(-1)?.date ?? null : null;
  const contractPayoffDate = contract.paidOff ? contract.rows.at(-1)?.date ?? null : null;
  const monthsSaved = payoffDate && contractPayoffDate ? monthsBetween(payoffDate, contractPayoffDate) : null;
  const contractInterest = sum(contract.rows, "interest");
  const projectedInterest = sum(rows, "interest");

  const pmiRequestDate =
    pmiRequestRow && (!pmiAutoEndDate || pmiRequestRow.date < pmiAutoEndDate) ? pmiRequestRow.date : null;
  const pmiEndsDate = pmiAutoEndDate && payoffDate && payoffDate < pmiAutoEndDate ? payoffDate : pmiAutoEndDate;

  // Chart series: one point per payment month plus a starting point, with the
  // contract balance alongside and the home value as a step function.
  const startDate = addMonths(mortgage.first_payment_date, -1);
  const length = Math.max(rows.length, contract.rows.length);
  const series = [];
  if (length > 0) {
    series.push({
      date: startDate,
      balance: projected.startBalance,
      contractBalance: mortgage.original_principal,
      value: valueAt(home, startDate),
      isFuture: startDate > today,
    });
  }
  for (let i = 0; i < length; i += 1) {
    const date = rows[i]?.date ?? contract.rows[i].date;
    // Future value holds at today's estimate; past value steps with valuations.
    const value = date > today ? currentValue : valueAt(home, date);
    series.push({
      date,
      // Null past each schedule's last payment, so its line ends at payoff.
      balance: rows[i]?.balance ?? null,
      contractBalance: contract.rows[i]?.balance ?? null,
      value,
      anchored: rows[i]?.anchored ?? false,
      isFuture: date > today,
    });
  }

  const postPayoffCost = costsAt(home.costs, payoffDate ?? today);

  return {
    ...base,
    hasMortgage: true,
    pi: projected.pi,
    currentBalance,
    principalPaid: Math.max(0, mortgage.original_principal - currentBalance),
    equity: currentValue != null ? currentValue - currentBalance : null,
    ltvPct: currentValue > 0 ? (currentBalance / currentValue) * 100 : null,
    nextPayment,
    payoffDate,
    contractPayoffDate,
    monthsSaved,
    paymentsRemaining: future.length,
    interestPaid: sum(past, "interest"),
    interestRemaining: sum(future, "interest"),
    interestSaved: contractInterest - projectedInterest,
    neverPaysOff: !projected.paidOff,
    pmiAutoEndDate: pmiEndsDate,
    pmiRequestDate,
    postPayoffMonthly: monthlyHoldingCost(postPayoffCost),
    rows: fullRows,
    contractRows: contract.rows,
    series,
  };
}
