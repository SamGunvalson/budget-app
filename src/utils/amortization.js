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
 * Each row is one scheduled payment. Dated events in that payment's period
 * (on or after its date, before the next one) are then applied in date
 * order: extra principal reduces the balance, a statement balance replaces
 * it. On the same day, payments apply before the statement (a statement
 * reflects that day's activity). Events dated before the first payment
 * adjust the starting balance. Interest for a month accrues on the balance
 * left after the previous period's events.
 *
 * @param {object} mortgage  Loan terms (see homeTracking.js for the shape).
 * @param {object} [opts]
 * @param {boolean} [opts.extras=true]        Apply recurring + one-off extra principal.
 * @param {boolean} [opts.checkpoints=true]   Re-anchor at statement balances.
 * @param {number}  [opts.additionalMonthly=0] What-if extra principal per month…
 * @param {string}  [opts.additionalFrom]      …on payments dated after this date.
 * @returns {{
 *   rows: Array<{index, date, interest, principal, extra, payment, afterPayment,
 *                events: Array<{date, balance}>, balance, anchored}>,
 *   originalBalance: number, preEvents: Array<{date, balance}>, startBalance: number,
 *   pi: number, status: 'paid'|'stalled'|'beyond'|null, paidOff: boolean, paidOffOn: string|null }}
 *   `payment` is the scheduled P&I actually paid (interest + principal);
 *   `extra` is additional principal; `afterPayment` is the balance right after
 *   the scheduled payment; `events` are the balances after each later event;
 *   `balance` is what is owed at the end of the period.
 *   `status`: paid off, `stalled` (payments no longer reduce principal, so it
 *   never pays off), or `beyond` (still amortizing at MAX_SCHEDULE_MONTHS).
 */
export function buildSchedule(mortgage, opts = {}) {
  const { extras = true, checkpoints = true, additionalMonthly = 0, additionalFrom = null } = opts;
  const first = mortgage?.first_payment_date;
  const term = Number(mortgage?.term_months) || 0;
  const pi = scheduledPI(mortgage);
  const originalBalance = Math.max(0, Number(mortgage?.original_principal) || 0);
  let balance = originalBalance;
  const empty = { rows: [], originalBalance, preEvents: [], startBalance: balance, pi, status: null, paidOff: false, paidOffOn: null };
  if (!first || term <= 0 || balance <= 0 || pi <= 0) return empty;

  const r = monthlyRate(mortgage.annual_rate_milli);
  // One date-ordered event stream; payments sort before statements on a tie.
  const events = [
    ...(extras ? mortgage.extra_payments ?? [] : []).map((e) => ({
      date: e.date, kind: 0, amount: Math.max(0, Number(e.amount) || 0),
    })),
    ...(checkpoints ? mortgage.balance_checkpoints ?? [] : []).map((c) => ({
      date: c.date, kind: 1, balance: Math.max(0, Number(c.balance) || 0),
    })),
  ].sort((a, b) => byDate(a, b) || a.kind - b.kind);
  const recurringExtra = extras ? Math.max(0, Number(mortgage.extra_monthly) || 0) : 0;
  const recurringFrom = mortgage.extra_monthly_start || first;
  const whatIf = Math.max(0, Number(additionalMonthly) || 0);

  let paidOffOn = null;
  // Applies one event; returns the principal it removed (0 for a statement).
  const apply = (e) => {
    const before = balance;
    if (e.kind === 1) balance = e.balance;
    else balance = Math.max(0, balance - e.amount);
    if (before > 0 && balance === 0 && !paidOffOn) paidOffOn = e.date;
    return e.kind === 1 ? 0 : before - balance;
  };

  let evIdx = 0;
  const preEvents = [];
  while (evIdx < events.length && events[evIdx].date < first) {
    apply(events[evIdx]);
    preEvents.push({ date: events[evIdx].date, balance });
    evIdx += 1;
  }
  if (balance === 0) return { ...empty, preEvents, startBalance: 0, status: "paid", paidOff: true, paidOffOn };
  paidOffOn = null;
  const startBalance = balance;

  const rows = [];
  for (let k = 0; balance > 0 && k < MAX_SCHEDULE_MONTHS; k += 1) {
    const date = addMonths(first, k);
    const nextDate = addMonths(first, k + 1);
    const interest = Math.round(balance * r);
    let principal = Math.min(Math.max(0, pi - interest), balance);
    // Final scheduled payment absorbs the few cents left by rounding.
    if (k >= term - 1 && balance - principal > 0 && balance - principal < pi) principal = balance;
    balance -= principal;
    if (balance === 0) paidOffOn = date;
    const afterPayment = balance;

    const rowEvents = [];
    let extra = 0;
    let anchored = false;
    // Recurring and what-if extra go in with the scheduled payment.
    let withPayment = 0;
    if (recurringExtra && date >= recurringFrom) withPayment += recurringExtra;
    if (whatIf && additionalFrom && date > additionalFrom) withPayment += whatIf;
    if (withPayment && balance > 0) {
      extra += apply({ date, kind: 0, amount: withPayment });
      rowEvents.push({ date, balance });
    }
    while (evIdx < events.length && events[evIdx].date < nextDate) {
      const e = events[evIdx];
      extra += apply(e);
      if (e.kind === 1) anchored = true;
      rowEvents.push({ date: e.date, balance });
      evIdx += 1;
    }

    rows.push({
      index: k + 1, date, interest, principal, extra, payment: interest + principal,
      afterPayment, events: rowEvents, balance, anchored,
    });
  }

  let status = "paid";
  if (balance > 0) {
    // Payments that no longer reduce principal mean it never pays off.
    const last = rows.at(-1);
    status = last && last.principal + last.extra === 0 && !last.anchored ? "stalled" : "beyond";
  }
  return {
    rows, originalBalance, preEvents, startBalance, pi, status,
    paidOff: status === "paid", paidOffOn: status === "paid" ? paidOffOn : null,
  };
}

/**
 * What is owed at the end of `dateStr`, using each payment's and event's own
 * date: an extra payment later in the month is not counted early.
 */
export function balanceOn(schedule, dateStr) {
  let balance = schedule.originalBalance;
  for (const e of schedule.preEvents) {
    if (e.date <= dateStr) balance = e.balance;
  }
  for (const row of schedule.rows) {
    if (row.date > dateStr) break;
    balance = row.afterPayment;
    for (const e of row.events) {
      if (e.date > dateStr) break;
      balance = e.balance;
    }
  }
  return balance;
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
  // Balance by actual dates: a payment later this month isn't counted yet.
  const currentBalance = balanceOn(projected, today);
  const nextPayment = fullRows[todayIdx + 1] ?? null;
  const past = fullRows.slice(0, todayIdx + 1);
  const future = fullRows.slice(todayIdx + 1);

  const payoffDate = projected.paidOffOn;
  const contractPayoffDate = contract.paidOffOn;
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
    // The payment row payoff falls in (chart x-axis points are row dates).
    payoffRowDate: projected.paidOff ? rows.at(-1)?.date ?? null : null,
    contractPayoffDate,
    monthsSaved,
    paymentsRemaining: future.length,
    interestPaid: sum(past, "interest"),
    interestRemaining: sum(future, "interest"),
    interestSaved: contractInterest - projectedInterest,
    // `stalled`: payments stopped reducing principal. `beyond`: still
    // amortizing when the projection ends (horizonDate), just very slowly.
    neverPaysOff: projected.status === "stalled",
    beyondHorizon: projected.status === "beyond",
    horizonDate: projected.status === "beyond" ? rows.at(-1)?.date ?? null : null,
    pmiAutoEndDate: pmiEndsDate,
    pmiRequestDate,
    postPayoffMonthly: monthlyHoldingCost(postPayoffCost),
    rows: fullRows,
    contractRows: contract.rows,
    series,
  };
}
