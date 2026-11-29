import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addListEntry,
  formatRate,
  normalizeHomeTracking,
  parseMoneyInput,
  parseRateInput,
  recordCosts,
  removeHome,
  removeListEntry,
  upsertHome,
  validateHome,
} from "../src/utils/homeTracking.js";

const mortgage = {
  original_principal: 20_000_000,
  annual_rate_milli: 6125,
  term_months: 360,
  first_payment_date: "2020-02-01",
};

test("normalize tolerates empty and malformed stored values", () => {
  assert.deepEqual(normalizeHomeTracking(null), { homes: [] });
  assert.deepEqual(normalizeHomeTracking({}), { homes: [] });
  const { homes } = normalizeHomeTracking({
    homes: [
      null,
      {
        name: "Maple",
        purchase_price: "25000000",
        valuations: [{ date: "2024-01-01", value: 1 }, { date: "bad", value: 5 }, { date: "2023-01-01", value: 2 }],
        mortgage: { ...mortgage, balance_checkpoints: [{ date: "2022-01-01", balance: -5 }] },
      },
    ],
  });
  assert.equal(homes.length, 1);
  assert.ok(homes[0].id);
  assert.equal(homes[0].purchase_price, 25_000_000);
  assert.deepEqual(homes[0].valuations.map((v) => v.date), ["2023-01-01", "2024-01-01"]);
  assert.deepEqual(homes[0].mortgage.balance_checkpoints, []);
  assert.deepEqual(homes[0].costs, []);
});

test("validateHome flags missing loan terms", () => {
  assert.deepEqual(validateHome({ name: "Maple", mortgage }), {});
  const errors = validateHome({ name: " ", mortgage: { ...mortgage, term_months: 0, first_payment_date: null } });
  assert.ok(errors.name && errors.term_months && errors.first_payment_date);
  assert.ok(validateHome({ name: "Maple", purchase_price: 10_000_000, mortgage }).original_principal);
  assert.deepEqual(validateHome({ name: "Cash purchase", purchase_price: 10_000_000, mortgage: null }), {});
});

test("upsert, list entries and removal", () => {
  let state = upsertHome({ homes: [] }, { id: "h1", name: "Maple", mortgage, costs: [] });
  state = addListEntry(state, "h1", "valuations", { date: "2025-05-01", value: 30_000_000 });
  state = addListEntry(state, "h1", "valuations", { date: "2025-05-01", value: 31_000_000 });
  assert.equal(state.homes[0].valuations.length, 1, "same-day entry replaces");
  assert.equal(state.homes[0].valuations[0].value, 31_000_000);

  state = addListEntry(state, "h1", "balance_checkpoints", { date: "2025-06-15", balance: 18_000_000 });
  const cpId = state.homes[0].mortgage.balance_checkpoints[0].id;
  state = removeListEntry(state, "h1", "balance_checkpoints", cpId);
  assert.deepEqual(state.homes[0].mortgage.balance_checkpoints, []);

  state = upsertHome(state, { ...state.homes[0], name: "Maple St" });
  assert.equal(state.homes.length, 1);
  assert.equal(state.homes[0].name, "Maple St");
  assert.deepEqual(removeHome(state, "h1"), { homes: [] });
});

test("recordCosts only adds an entry when the costs change", () => {
  let state = upsertHome({ homes: [] }, { id: "h1", name: "Maple", mortgage, costs: [] });
  const cost = { effective_date: "2025-01-01", property_tax_annual: 400_000, insurance_annual: 150_000, pmi_monthly: 0, hoa_monthly: 0 };
  state = recordCosts(state, "h1", cost);
  state = recordCosts(state, "h1", { ...cost, effective_date: "2025-06-01" });
  assert.equal(state.homes[0].costs.length, 1);
  state = recordCosts(state, "h1", { ...cost, effective_date: "2026-01-01", property_tax_annual: 420_000 });
  assert.deepEqual(state.homes[0].costs.map((c) => c.effective_date), ["2025-01-01", "2026-01-01"]);
});

test("rate input round-trips thousandths of a percent", () => {
  assert.equal(parseRateInput("6.125"), 6125);
  assert.equal(parseRateInput("6.5%"), 6500);
  assert.equal(parseRateInput(" 0 "), 0);
  assert.equal(parseRateInput(""), null);
  assert.equal(parseRateInput("abc"), null);
  assert.equal(formatRate(6125), "6.125");
  assert.equal(formatRate(6500), "6.5");
  assert.equal(formatRate(null), "");
});

test("extra payments on the same day are both kept", () => {
  let state = upsertHome({ homes: [] }, { id: "h1", name: "Maple", mortgage, costs: [] });
  state = addListEntry(state, "h1", "extra_payments", { date: "2026-03-01", amount: 50_000, note: "bonus" });
  state = addListEntry(state, "h1", "extra_payments", { date: "2026-03-01", amount: 30_000 });
  const payments = state.homes[0].mortgage.extra_payments;
  assert.equal(payments.length, 2);
  assert.deepEqual(payments.map((p) => p.amount).sort(), [30_000, 50_000]);
  assert.equal(payments.find((p) => p.amount === 50_000).note, "bonus");
  // Removing one by id leaves the other.
  state = removeListEntry(state, "h1", "extra_payments", payments[0].id);
  assert.equal(state.homes[0].mortgage.extra_payments.length, 1);
});

test("money input accepts commas and $, and rejects what it cannot read", () => {
  assert.deepEqual(parseMoneyInput("1,200"), { cents: 120_000 });
  assert.deepEqual(parseMoneyInput("$95.50"), { cents: 9_550 });
  assert.deepEqual(parseMoneyInput(" 300 "), { cents: 30_000 });
  assert.deepEqual(parseMoneyInput(".5"), { cents: 50 });
  assert.deepEqual(parseMoneyInput(""), { cents: null });
  for (const bad of ["abc", "-5", "1.2.3", "12a", "1e5"]) {
    assert.ok(parseMoneyInput(bad).error, bad);
  }
});

test("ids are UUIDs from the shared helper", () => {
  const { homes } = normalizeHomeTracking({ homes: [{ name: "Maple" }] });
  assert.match(homes[0].id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
