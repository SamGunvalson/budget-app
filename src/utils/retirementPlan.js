// The `retirement_plan` user preference: household, assumptions and saved
// scenarios for the Retirement page, plus the glue that turns a scenario and
// the user's actual numbers into engine inputs (see ./retirement.js).
//
// Money is integer cents in today's dollars. Rates are basis points
// (400 = 4%); percentages that are user-facing whole numbers end in `_pct`.

import { newId } from "./ids.js";
import { FILL_TARGETS, rmdStartAge } from "../data/taxTables.js";
import {
  earliestRetirement,
  horizonYears,
  projectToFI,
  runHistorical,
  solveMaxSpending,
} from "./retirement.js";

export const RETIREMENT_PLAN_KEY = "retirement_plan";

export const SPENDING_MODELS = {
  constant: { label: "Constant", hint: "Spend the same, inflation-adjusted, every year." },
  percent: { label: "Percent of portfolio", hint: "Withdraw a fixed share of what's left each year, with a spending floor." },
  guardrails: { label: "Guardrails", hint: "Start at your target; cut spending after bad years and raise it after good ones." },
};

const MODEL_DEFAULTS = {
  constant: {},
  percent: { rate_bp: 400, floor_pct: 70 },
  guardrails: { band_pct: 20, adjust_pct: 10, floor_pct: 75 },
};

export const DEFAULT_ASSUMPTIONS = {
  stock_pct: 75,
  expense_bp: 18,
  projection_real_return_bp: 500,
  swr_bp: 400,
};

export const TREATMENTS = {
  taxable: { label: "Taxable", hint: "Brokerage or cash; gains taxed when sold" },
  traditional: { label: "Traditional", hint: "Pre-tax 401(k)/IRA; withdrawals taxed as income" },
  roth: { label: "Roth", hint: "Tax-free after 59½" },
  hsa: { label: "HSA", hint: "Assumed spent on medical costs, tax-free" },
};

export const WITHDRAWAL_STRATEGIES = {
  conventional: { label: "Conventional", hint: "Taxable first, then Traditional, then Roth." },
  fill: { label: "Bracket filling", hint: "Draw Traditional up to a bracket each year, then Taxable, then Roth." },
  ladder: { label: "Roth ladder", hint: "Convert Traditional to Roth up to a bracket each year; conversions are usable 5 years later." },
};

export const INCOME_KINDS = {
  social_security: "Social Security",
  ordinary: "Pension or other taxable",
  none: "Tax-free",
};

/** Default tax treatment for an account type. */
export function defaultTreatment(type) {
  if (type === "retirement") return { treatment: "traditional", roth_pct: 0, basis_pct: 100 };
  if (type === "brokerage") return { treatment: "taxable", roth_pct: 0, basis_pct: 60 };
  return { treatment: "taxable", roth_pct: 0, basis_pct: 100 };
}

const int = (v, fallback = 0) => {
  const n = Math.round(Number(v));
  return v != null && v !== "" && Number.isFinite(n) ? n : fallback;
};
const optInt = (v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const nonNeg = (v) => Math.max(0, int(v));
const optNonNeg = (v) => {
  const n = optInt(v);
  return n == null ? null : Math.max(0, n);
};

function normalizeModel(m) {
  const type = MODEL_DEFAULTS[m?.type] ? m.type : "constant";
  const d = MODEL_DEFAULTS[type];
  if (type === "percent") {
    return { type, rate_bp: clamp(int(m.rate_bp, d.rate_bp), 1, 2000), floor_pct: clamp(int(m.floor_pct, d.floor_pct), 0, 100) };
  }
  if (type === "guardrails") {
    return {
      type,
      band_pct: clamp(int(m.band_pct, d.band_pct), 1, 100),
      adjust_pct: clamp(int(m.adjust_pct, d.adjust_pct), 1, 50),
      floor_pct: clamp(int(m.floor_pct, d.floor_pct), 0, 100),
    };
  }
  return { type };
}

/** The defaults for a newly chosen spending model. */
export function defaultModel(type) {
  return normalizeModel({ type });
}

function normalizeTreatment(t, fallback) {
  const base = fallback ?? defaultTreatment("brokerage");
  if (!t || typeof t !== "object") return { ...base };
  return {
    treatment: TREATMENTS[t.treatment] ? t.treatment : base.treatment,
    roth_pct: clamp(int(t.roth_pct, base.roth_pct), 0, 100),
    basis_pct: clamp(int(t.basis_pct, base.basis_pct), 0, 100),
  };
}

function normalizeStrategy(w) {
  const type = WITHDRAWAL_STRATEGIES[w?.type] ? w.type : "conventional";
  if (type === "conventional") return { type };
  return { type, bracket_top: FILL_TARGETS[w.bracket_top] ? String(w.bracket_top) : "12" };
}

function normalizeTax(t) {
  const x = t && typeof t === "object" ? t : {};
  const accounts = {};
  if (x.accounts && typeof x.accounts === "object") {
    for (const [id, v] of Object.entries(x.accounts)) accounts[id] = normalizeTreatment(v);
  }
  let mix = null;
  if (x.contribution_mix && typeof x.contribution_mix === "object") {
    const m = Object.fromEntries(["tx", "tr", "ro", "hs"].map((k) => [k, clamp(int(x.contribution_mix[k], 0), 0, 100)]));
    if (m.tx + m.tr + m.ro + m.hs === 100) mix = m;
  }
  return {
    enabled: x.enabled !== false,
    filing_status: x.filing_status === "single" || x.filing_status === "mfj" ? x.filing_status : null,
    state_rate_bp: clamp(int(x.state_rate_bp, 0), 0, 1500),
    accounts,
    partner_treatment: normalizeTreatment(x.partner_treatment, defaultTreatment("retirement")),
    contribution_mix: mix,
  };
}

function normalizeStream(s) {
  return {
    id: s.id || newId(),
    name: typeof s.name === "string" ? s.name : "",
    owner: s.owner === "partner" ? "partner" : "me",
    start_age: clamp(int(s.start_age, 67), 0, 120),
    annual: nonNeg(s.annual),
    inflation_adjusted: s.inflation_adjusted !== false,
    kind: INCOME_KINDS[s.kind] ? s.kind : /social/i.test(s.name ?? "") ? "social_security" : "ordinary",
  };
}

function normalizeScenario(s) {
  const retire = optInt(s.retire_age);
  return {
    id: s.id || newId(),
    name: typeof s.name === "string" && s.name.trim() ? s.name : "Scenario",
    annual_spending: optNonNeg(s.annual_spending),
    annual_savings: optNonNeg(s.annual_savings),
    retire_age: retire == null ? null : clamp(retire, 0, 120),
    spending_model: normalizeModel(s.spending_model),
    withdrawal_strategy: normalizeStrategy(s.withdrawal_strategy),
    income_streams: (Array.isArray(s.income_streams) ? s.income_streams : [])
      .filter((x) => x && typeof x === "object")
      .map(normalizeStream),
  };
}

/** A new scenario that follows the user's actual spending and savings. */
export function newScenario(name = "Current path") {
  return normalizeScenario({ name });
}

function normalizePartner(p) {
  if (!p || typeof p !== "object") return null;
  return {
    name: typeof p.name === "string" ? p.name : "",
    birth_year: optInt(p.birth_year),
    end_age: clamp(int(p.end_age, 95), 1, 120),
    portfolio: nonNeg(p.portfolio),
    annual_savings: nonNeg(p.annual_savings),
  };
}

/** A well-formed plan from whatever is stored (null, partial, old). */
export function normalizeRetirementPlan(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const a = r.assumptions ?? {};
  const scenarios = (Array.isArray(r.scenarios) ? r.scenarios : []).filter((s) => s && typeof s === "object").map(normalizeScenario);
  if (!scenarios.length) scenarios.push(newScenario());
  const active = scenarios.some((s) => s.id === r.active_scenario_id) ? r.active_scenario_id : scenarios[0].id;
  return {
    me: { birth_year: optInt(r.me?.birth_year), end_age: clamp(int(r.me?.end_age, 95), 1, 120) },
    partner: normalizePartner(r.partner),
    account_ids: Array.isArray(r.account_ids) ? r.account_ids.filter((id) => typeof id === "string") : null,
    assumptions: {
      stock_pct: clamp(int(a.stock_pct, DEFAULT_ASSUMPTIONS.stock_pct), 0, 100),
      expense_bp: clamp(int(a.expense_bp, DEFAULT_ASSUMPTIONS.expense_bp), 0, 500),
      projection_real_return_bp: clamp(int(a.projection_real_return_bp, DEFAULT_ASSUMPTIONS.projection_real_return_bp), -500, 1500),
      swr_bp: clamp(int(a.swr_bp, DEFAULT_ASSUMPTIONS.swr_bp), 100, 1500),
    },
    target_success_pct: clamp(int(r.target_success_pct, 95), 50, 100),
    tax: normalizeTax(r.tax),
    scenarios,
    active_scenario_id: active,
  };
}

/** True once the plan has what the engine needs (a birth year). */
export function isPlanReady(plan) {
  return plan.me.birth_year != null;
}

/** Field errors for the setup form; empty when valid. */
export function validateSetup(plan, currentYear) {
  const errors = {};
  const checkPerson = (p, prefix) => {
    if (p.birth_year == null || p.birth_year < currentYear - 110 || p.birth_year > currentYear - 10) {
      errors[`${prefix}birth_year`] = `Enter a birth year between ${currentYear - 110} and ${currentYear - 10}.`;
    } else if (p.end_age <= currentYear - p.birth_year) {
      errors[`${prefix}end_age`] = "The plan must run past this person's current age.";
    }
  };
  checkPerson(plan.me, "");
  if (plan.partner) checkPerson(plan.partner, "partner_");
  return errors;
}

// ── Scenario list edits ─────────────────────────────────────────────────────

export function upsertScenario(plan, scenario) {
  const next = normalizeScenario(scenario);
  const exists = plan.scenarios.some((s) => s.id === next.id);
  return {
    ...plan,
    scenarios: exists ? plan.scenarios.map((s) => (s.id === next.id ? next : s)) : [...plan.scenarios, next],
    active_scenario_id: next.id,
  };
}

export function duplicateScenario(plan, scenarioId) {
  const src = plan.scenarios.find((s) => s.id === scenarioId);
  if (!src) return plan;
  const copy = normalizeScenario({
    ...src,
    id: newId(),
    name: `${src.name} (copy)`,
    income_streams: src.income_streams.map((x) => ({ ...x, id: newId() })),
  });
  return { ...plan, scenarios: [...plan.scenarios, copy], active_scenario_id: copy.id };
}

/** Remove a scenario; the last one can't be removed. */
export function removeScenario(plan, scenarioId) {
  if (plan.scenarios.length <= 1) return plan;
  const scenarios = plan.scenarios.filter((s) => s.id !== scenarioId);
  const active = plan.active_scenario_id === scenarioId ? scenarios[0].id : plan.active_scenario_id;
  return { ...plan, scenarios, active_scenario_id: active };
}

// ── Resolving a scenario against actuals ────────────────────────────────────

/**
 * Engine inputs for `scenario` (yearsToRetire left undefined when the
 * scenario asks to solve for it).
 *
 * ctx: { currentYear, portfolio (cents, the user's included accounts),
 *        actualSpending, actualSavings (cents/yr, trailing 12 months) }
 */
export function scenarioInputs(plan, scenario, ctx) {
  const people = [{ age: ctx.currentYear - plan.me.birth_year, endAge: plan.me.end_age }];
  const partner = plan.partner?.birth_year != null ? plan.partner : null;
  if (partner) people.push({ age: ctx.currentYear - partner.birth_year, endAge: partner.end_age });
  const savings = scenario.annual_savings ?? Math.max(0, ctx.actualSavings ?? 0);
  const inputs = {
    people,
    portfolio: Math.max(0, ctx.portfolio ?? 0) + (partner?.portfolio ?? 0),
    annualSavings: savings + (partner?.annual_savings ?? 0),
    yearsToRetire: scenario.retire_age == null ? undefined : Math.max(0, scenario.retire_age - people[0].age),
    spending: scenario.annual_spending ?? Math.max(0, ctx.actualSpending ?? 0),
    model: scenario.spending_model,
    incomes: scenario.income_streams
      .filter((s) => s.owner === "me" || partner)
      .map((s) => ({
        person: s.owner === "partner" ? 1 : 0,
        startAge: s.start_age,
        annual: s.annual,
        inflationAdjusted: s.inflation_adjusted,
        kind: s.kind,
      })),
    stockPct: plan.assumptions.stock_pct,
    expenseBp: plan.assumptions.expense_bp,
    startYear: ctx.currentYear,
  };
  if (!plan.tax.enabled) return inputs;

  const buckets = planBuckets(plan, ctx, partner);
  return {
    ...inputs,
    buckets,
    mix: contributionMix(plan, buckets),
    tax: {
      status: plan.tax.filing_status ?? (partner ? "mfj" : "single"),
      stateRate: plan.tax.state_rate_bp / 10000,
      rmdAge: rmdStartAge(plan.me.birth_year),
      strategy: scenario.withdrawal_strategy,
    },
  };
}

/** Add `value` cents with tax `treatment` to the bucket set `b` (mutates). */
function addToBuckets(b, value, t) {
  const v = Math.max(0, Math.round(value));
  const basis = (x) => Math.round((x * t.basis_pct) / 100);
  if (t.treatment === "taxable") {
    b.tx += v;
    b.txb += basis(v);
  } else if (t.treatment === "roth") {
    b.ro += v;
    b.rob += basis(v);
  } else if (t.treatment === "hsa") {
    b.hs += v;
  } else {
    const roth = Math.round((v * t.roth_pct) / 100);
    b.tr += v - roth;
    b.ro += roth;
    b.rob += basis(roth);
  }
}

/**
 * The portfolio split by tax treatment: each included account by its saved
 * (or default) treatment, plus the partner's manual total. Without account
 * detail (ctx.accounts) the whole portfolio counts as taxable cash.
 */
export function planBuckets(plan, ctx, partner = plan.partner) {
  const b = { tx: 0, txb: 0, tr: 0, ro: 0, rob: 0, hs: 0 };
  if (Array.isArray(ctx.accounts)) {
    for (const a of ctx.accounts) addToBuckets(b, a.balance, treatmentFor(plan, a));
  } else {
    addToBuckets(b, ctx.portfolio ?? 0, { treatment: "taxable", roth_pct: 0, basis_pct: 100 });
  }
  if (partner?.portfolio) addToBuckets(b, partner.portfolio, plan.tax.partner_treatment);
  return b;
}

/** An account's saved tax treatment, or the default for its type. */
export function treatmentFor(plan, account) {
  return plan.tax.accounts[account.id] ?? defaultTreatment(account.type);
}

/** Where savings go: the saved mix, else proportional to today's buckets. */
export function contributionMix(plan, buckets) {
  const m = plan.tax.contribution_mix;
  if (m) return { tx: m.tx / 100, tr: m.tr / 100, ro: m.ro / 100, hs: m.hs / 100 };
  const total = buckets.tx + buckets.tr + buckets.ro + buckets.hs;
  if (!(total > 0)) return { tx: 1, tr: 0, ro: 0, hs: 0 };
  return { tx: buckets.tx / total, tr: buckets.tr / total, ro: buckets.ro / total, hs: buckets.hs / total };
}

/**
 * Everything the page shows for one scenario.
 *
 * Returns { inputs, age, earliest, retireAt, retireSolved, unreachable,
 *           historical, maxSpending, projection } where `retireAt` is years
 * from now, `earliest` is the first retirement year meeting the target
 * success rate (null if none), and `historical` is null only when the plan is
 * longer than the market history.
 */
export function evaluateScenario(plan, scenario, ctx, data) {
  const inputs = scenarioInputs(plan, scenario, ctx);
  const target = plan.target_success_pct / 100;
  const age = inputs.people[0].age;
  const earliest = earliestRetirement(inputs, data, target);
  const retireSolved = inputs.yearsToRetire === undefined;
  let retireAt = inputs.yearsToRetire;
  let unreachable = false;
  if (retireSolved) {
    if (earliest) retireAt = earliest.yearsToRetire;
    else {
      // Nothing meets the target: show the plan retiring at 65 (or now).
      unreachable = true;
      retireAt = Math.max(0, 65 - age);
    }
  }
  retireAt = Math.min(retireAt, horizonYears(inputs) - 1);
  const resolved = { ...inputs, yearsToRetire: retireAt };
  return {
    inputs: resolved,
    age,
    earliest,
    retireAt,
    retireSolved,
    unreachable,
    historical: runHistorical(resolved, data),
    maxSpending: solveMaxSpending(resolved, data, target),
    projection: projectToFI(resolved, {
      realReturnBp: plan.assumptions.projection_real_return_bp,
      swrBp: plan.assumptions.swr_bp,
    }),
  };
}

// ── Form input helpers ──────────────────────────────────────────────────────

/** "4.25" → 425 basis points; null for blank or invalid. */
export function parsePercentToBp(text) {
  const t = String(text ?? "").trim().replace(/%$/, "").trim();
  if (t === "" || !/^-?\d*\.?\d*$/.test(t) || t === "-" || t === ".") return null;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}

/** 425 → "4.25"; 400 → "4". */
export function formatBp(bp) {
  if (bp == null) return "";
  return String(Number((bp / 100).toFixed(2)));
}
