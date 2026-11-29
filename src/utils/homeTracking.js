// The `home_tracking` user preference: one JSON value holding manually tracked
// homes, their mortgage terms, valuations and housing costs. Kept out of the
// accounts tables on purpose so a home never counts toward net worth.
// Pure helpers for normalizing, validating and editing the value;
// the Home tab reads/writes it through the user-preference offline wrappers.
//
// Money is integer cents. `annual_rate_milli` is thousandths of a percent.

import { newId } from "./ids.js";

export const HOME_TRACKING_KEY = "home_tracking";

/**
 * Lists on a home that hold dated entries, and where each lives.
 * `onePerDay`: a new entry replaces one on the same date (a value, balance or
 * cost set is a point-in-time fact). Extra payments are separate events, so
 * two on one day both count.
 */
export const HOME_LISTS = {
  valuations: { inMortgage: false, dateKey: "date", onePerDay: true },
  costs: { inMortgage: false, dateKey: "effective_date", onePerDay: true },
  extra_payments: { inMortgage: true, dateKey: "date", onePerDay: false },
  balance_checkpoints: { inMortgage: true, dateKey: "date", onePerDay: true },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const isDate = (v) => typeof v === "string" && DATE_RE.test(v);
const cents = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? n : 0;
};
const optCents = (v) => (v == null || v === "" ? null : cents(v));

function sortList(list, dateKey) {
  return [...list].sort((a, b) => (a[dateKey] < b[dateKey] ? -1 : a[dateKey] > b[dateKey] ? 1 : 0));
}

function normalizeCost(c) {
  return {
    id: c.id || newId(),
    effective_date: c.effective_date,
    property_tax_annual: Math.max(0, cents(c.property_tax_annual)),
    insurance_annual: Math.max(0, cents(c.insurance_annual)),
    pmi_monthly: Math.max(0, cents(c.pmi_monthly)),
    hoa_monthly: Math.max(0, cents(c.hoa_monthly)),
  };
}

function normalizeMortgage(m) {
  if (!m || typeof m !== "object") return null;
  return {
    original_principal: Math.max(0, cents(m.original_principal)),
    annual_rate_milli: Math.max(0, cents(m.annual_rate_milli)),
    term_months: Math.max(0, cents(m.term_months)),
    first_payment_date: isDate(m.first_payment_date) ? m.first_payment_date : null,
    monthly_pi_override: optCents(m.monthly_pi_override),
    extra_monthly: Math.max(0, cents(m.extra_monthly)),
    extra_monthly_start: isDate(m.extra_monthly_start) ? m.extra_monthly_start : null,
    extra_payments: sortList(
      (m.extra_payments ?? [])
        .filter((e) => isDate(e?.date) && cents(e.amount) > 0)
        .map((e) => ({ id: e.id || newId(), date: e.date, amount: cents(e.amount), note: e.note || "" })),
      "date",
    ),
    balance_checkpoints: sortList(
      (m.balance_checkpoints ?? [])
        .filter((e) => isDate(e?.date) && cents(e.balance) >= 0)
        .map((e) => ({ id: e.id || newId(), date: e.date, balance: cents(e.balance) })),
      "date",
    ),
  };
}

function normalizeHome(h) {
  return {
    id: h.id || newId(),
    name: typeof h.name === "string" ? h.name : "",
    purchase_date: isDate(h.purchase_date) ? h.purchase_date : null,
    purchase_price: optCents(h.purchase_price),
    valuations: sortList(
      (h.valuations ?? [])
        .filter((v) => isDate(v?.date) && cents(v.value) > 0)
        .map((v) => ({ id: v.id || newId(), date: v.date, value: cents(v.value), note: v.note || "" })),
      "date",
    ),
    costs: sortList((h.costs ?? []).filter((c) => isDate(c?.effective_date)).map(normalizeCost), "effective_date"),
    mortgage: normalizeMortgage(h.mortgage),
  };
}

/** A well-formed `{ homes: [] }` from whatever is stored (null, partial, old). */
export function normalizeHomeTracking(raw) {
  const homes = Array.isArray(raw?.homes) ? raw.homes.filter((h) => h && typeof h === "object") : [];
  return { homes: homes.map(normalizeHome) };
}

/** Field errors for a home being saved from the setup form; empty when valid. */
export function validateHome(home) {
  const errors = {};
  if (!home.name?.trim()) errors.name = "Give the home a name.";
  if (home.purchase_price != null && home.purchase_price <= 0) errors.purchase_price = "Enter a price above zero.";
  const m = home.mortgage;
  if (m) {
    if (!(m.original_principal > 0)) errors.original_principal = "Enter the original loan amount.";
    if (!(m.annual_rate_milli >= 0) || m.annual_rate_milli > 30000) errors.annual_rate_milli = "Enter a rate between 0% and 30%.";
    if (!(m.term_months > 0) || m.term_months > 600) errors.term_months = "Enter a term between 1 and 50 years.";
    if (!isDate(m.first_payment_date)) errors.first_payment_date = "Enter the first payment date.";
    if (m.monthly_pi_override != null && m.monthly_pi_override <= 0) errors.monthly_pi_override = "Leave blank or enter an amount above zero.";
    if (m.original_principal > 0 && home.purchase_price > 0 && m.original_principal > home.purchase_price * 1.5) {
      errors.original_principal = "The loan is far larger than the purchase price. Check both amounts.";
    }
  }
  return errors;
}

/** Insert or replace a home by id. */
export function upsertHome(state, home) {
  const next = normalizeHome(home);
  const exists = state.homes.some((h) => h.id === next.id);
  return { homes: exists ? state.homes.map((h) => (h.id === next.id ? next : h)) : [...state.homes, next] };
}

export function removeHome(state, homeId) {
  return { homes: state.homes.filter((h) => h.id !== homeId) };
}

function mapList(state, homeId, list, fn) {
  const spec = HOME_LISTS[list];
  if (!spec) throw new Error(`Unknown home list: ${list}`);
  return {
    homes: state.homes.map((h) => {
      if (h.id !== homeId) return h;
      if (spec.inMortgage) {
        if (!h.mortgage) return h;
        return normalizeHome({ ...h, mortgage: { ...h.mortgage, [list]: fn(h.mortgage[list] ?? []) } });
      }
      return normalizeHome({ ...h, [list]: fn(h[list] ?? []) });
    }),
  };
}

/**
 * Add an entry to one of a home's dated lists. For `onePerDay` lists an entry
 * on the same date as an existing one replaces it; extra payments accumulate.
 */
export function addListEntry(state, homeId, list, entry) {
  const { dateKey, onePerDay } = HOME_LISTS[list] ?? {};
  return mapList(state, homeId, list, (items) => [
    ...(onePerDay ? items.filter((e) => e[dateKey] !== entry[dateKey]) : items),
    { ...entry, id: entry.id || newId() },
  ]);
}

export function removeListEntry(state, homeId, list, entryId) {
  return mapList(state, homeId, list, (items) => items.filter((e) => e.id !== entryId));
}

/**
 * Record housing costs effective on a date. If they match what is already in
 * effect, nothing changes, so re-saving the setup form adds no duplicate entry.
 */
export function recordCosts(state, homeId, cost) {
  const home = state.homes.find((h) => h.id === homeId);
  if (!home) return state;
  const next = normalizeCost(cost);
  const current = [...home.costs].reverse().find((c) => c.effective_date <= next.effective_date);
  const same =
    current &&
    ["property_tax_annual", "insurance_annual", "pmi_monthly", "hoa_monthly"].every((k) => current[k] === next[k]);
  if (same) return state;
  return addListEntry(state, homeId, "costs", next);
}

// ── Money input ─────────────────────────────────────────────────────────────

/**
 * Parse a dollar amount typed into a form ("1,200", "$95.50", "  300 ").
 * Returns `{ cents }` (null when blank) or `{ error }` for anything that is
 * not a plain non-negative amount, so bad input is rejected instead of
 * silently becoming zero.
 */
export function parseMoneyInput(text) {
  const t = String(text ?? "").trim().replace(/^\$/, "").replace(/,/g, "").trim();
  if (t === "") return { cents: null };
  if (!/^(\d+\.?\d*|\.\d+)$/.test(t)) return { error: "Enter an amount like 1200 or 1,200.50." };
  const cents = Math.round(Number(t) * 100);
  if (!Number.isSafeInteger(cents)) return { error: "That amount is too large." };
  return { cents };
}

// ── Rate input ──────────────────────────────────────────────────────────────

/** "6.125" → 6125 (thousandths of a percent); null for blank or invalid. */
export function parseRateInput(text) {
  const t = String(text ?? "").trim().replace(/%$/, "");
  if (t === "" || !/^\d*\.?\d*$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 1000) : null;
}

/** 6125 → "6.125"; trailing zeros dropped (6500 → "6.5"). */
export function formatRate(milli) {
  if (milli == null) return "";
  return String(Number((milli / 1000).toFixed(3)));
}
