import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addMonths,
  buildHomeProjection,
  buildSchedule,
  balanceOn,
  computeMonthlyPI,
  costsAt,
  monthlyShare,
  monthsBetween,
  valueAt,
} from "../src/utils/amortization.js";

const loan30 = {
  original_principal: 20_000_000, // $200,000
  annual_rate_milli: 6000, // 6.000%
  term_months: 360,
  first_payment_date: "2020-02-01",
};

test("addMonths clamps to month end and crosses years", () => {
  assert.equal(addMonths("2026-01-31", 1), "2026-02-28");
  assert.equal(addMonths("2024-01-31", 1), "2024-02-29");
  assert.equal(addMonths("2026-11-15", 3), "2027-02-15");
  assert.equal(addMonths("2026-03-31", -1), "2026-02-28");
  assert.equal(addMonths("2026-01-15", -1), "2025-12-15");
  assert.equal(monthsBetween("2026-11-01", "2027-02-01"), 3);
});

test("monthly P&I matches published amortization tables", () => {
  assert.equal(computeMonthlyPI(20_000_000, 6000, 360), 119_910); // $1,199.10
  assert.equal(computeMonthlyPI(30_000_000, 6500, 360), 189_620); // $1,896.20
  assert.equal(computeMonthlyPI(20_000_000, 5000, 180), 158_159); // $1,581.59
  assert.equal(computeMonthlyPI(40_000_000, 6125, 360), 243_044); // $2,430.44
  assert.equal(computeMonthlyPI(0, 6000, 360), 0);
});

test("contract schedule pays off in exactly the term with a trimmed last payment", () => {
  const { rows, paidOff } = buildSchedule(loan30, { extras: false, checkpoints: false });
  assert.equal(paidOff, true);
  assert.equal(rows.length, 360);
  assert.equal(rows[0].date, "2020-02-01");
  assert.equal(rows[0].interest, 100_000); // 0.5% of $200k
  assert.equal(rows[0].principal, 19_910);
  assert.equal(rows.at(-1).date, "2050-01-01");
  assert.equal(rows.at(-1).balance, 0);
  assert.ok(Math.abs(rows.at(-1).payment - 119_910) < 200, "final payment is about one regular payment");
  const principal = rows.reduce((s, r) => s + r.principal, 0);
  assert.equal(principal, 20_000_000);
  const interest = rows.reduce((s, r) => s + r.interest, 0);
  // Published total interest is $231,676.38; cent rounding moves it by pennies.
  assert.ok(Math.abs(interest - 23_167_638) < 500, `interest ${interest}`);
});

test("zero-rate loan divides principal evenly", () => {
  const { rows } = buildSchedule({ ...loan30, annual_rate_milli: 0, term_months: 3, original_principal: 1000 });
  assert.deepEqual(rows.map((r) => r.principal), [334, 334, 332]);
  assert.ok(rows.every((r) => r.interest === 0));
});

test("recurring and one-off extra principal shorten the loan", () => {
  const base = buildSchedule(loan30);
  const extra = buildSchedule({
    ...loan30,
    extra_monthly: 20_000,
    extra_payments: [{ date: "2021-06-10", amount: 1_000_000 }],
  });
  assert.ok(extra.rows.length < base.rows.length - 60);
  // The one-off lands on the payment period it falls in (Jun 1 – Jun 30).
  const june = extra.rows.find((r) => r.date === "2021-06-01");
  assert.equal(june.extra, 20_000 + 1_000_000);
  assert.equal(extra.rows.at(-1).balance, 0);
  // Recurring extra can start later.
  const later = buildSchedule({ ...loan30, extra_monthly: 20_000, extra_monthly_start: "2025-01-01" });
  assert.equal(later.rows.find((r) => r.date === "2024-12-01").extra, 0);
  assert.equal(later.rows.find((r) => r.date === "2025-01-01").extra, 20_000);
});

test("statement checkpoints re-anchor the projected balance", () => {
  const anchored = buildSchedule({
    ...loan30,
    balance_checkpoints: [{ date: "2022-03-15", balance: 18_000_000 }],
  });
  const row = anchored.rows.find((r) => r.date === "2022-03-01");
  assert.equal(row.anchored, true);
  assert.equal(row.balance, 18_000_000);
  // Next month's interest is on the anchored balance.
  const next = anchored.rows.find((r) => r.date === "2022-04-01");
  assert.equal(next.interest, 90_000);
  // A checkpoint before the first payment sets the starting balance.
  const early = buildSchedule({ ...loan30, balance_checkpoints: [{ date: "2020-01-10", balance: 19_000_000 }] });
  assert.equal(early.startBalance, 19_000_000);
  assert.equal(early.rows[0].interest, 95_000);
  // A zero checkpoint ends the schedule there.
  const done = buildSchedule({ ...loan30, balance_checkpoints: [{ date: "2030-05-02", balance: 0 }] });
  assert.equal(done.rows.at(-1).date, "2030-05-01");
  assert.equal(done.paidOff, true);
});

test("a P&I override below the interest never pays off and stops at the guard", () => {
  const { rows, paidOff } = buildSchedule({ ...loan30, monthly_pi_override: 50_000 });
  assert.equal(paidOff, false);
  assert.equal(rows.length, 600);
});

test("annual tax and insurance split into months that sum exactly", () => {
  const annual = 543_211;
  let total = 0;
  for (let m = 1; m <= 12; m += 1) total += monthlyShare(annual, m);
  assert.equal(total, annual);
  assert.ok(Math.abs(monthlyShare(annual, 1) - monthlyShare(annual, 2)) <= 1);
});

test("costsAt picks the newest entry on or before the date, else the earliest", () => {
  const costs = [
    { effective_date: "2025-01-01", property_tax_annual: 2 },
    { effective_date: "2023-01-01", property_tax_annual: 1 },
  ];
  assert.equal(costsAt(costs, "2022-06-01").property_tax_annual, 1);
  assert.equal(costsAt(costs, "2024-06-01").property_tax_annual, 1);
  assert.equal(costsAt(costs, "2025-01-01").property_tax_annual, 2);
  assert.equal(costsAt([], "2025-01-01"), null);
});

test("valueAt steps through valuations from the purchase price", () => {
  const home = {
    purchase_date: "2020-01-15",
    purchase_price: 25_000_000,
    valuations: [{ date: "2023-05-01", value: 30_000_000 }, { date: "2021-05-01", value: 27_000_000 }],
  };
  assert.equal(valueAt(home, "2019-12-01"), null);
  assert.equal(valueAt(home, "2020-06-01"), 25_000_000);
  assert.equal(valueAt(home, "2022-01-01"), 27_000_000);
  assert.equal(valueAt(home, "2026-01-01"), 30_000_000);
});

const home = {
  purchase_date: "2020-01-10",
  purchase_price: 22_500_000, // $225,000 → $200k loan is ~89% LTV
  valuations: [{ date: "2026-06-01", value: 30_000_000 }],
  mortgage: { ...loan30 },
  costs: [
    { effective_date: "2020-01-01", property_tax_annual: 360_000, insurance_annual: 120_000, pmi_monthly: 9_000, hoa_monthly: 0 },
    { effective_date: "2026-01-01", property_tax_annual: 420_000, insurance_annual: 144_000, pmi_monthly: 9_000, hoa_monthly: 2_500 },
  ],
};

test("home projection: balance, equity, payment breakdown and post-payoff cost", () => {
  const p = buildHomeProjection(home, { today: "2026-11-28" });
  const nov = p.rows.find((r) => r.date === "2026-11-01");
  assert.equal(p.currentBalance, nov.balance);
  assert.equal(p.currentValue, 30_000_000);
  assert.equal(p.equity, 30_000_000 - nov.balance);
  assert.equal(p.nextPayment.date, "2026-12-01");
  assert.equal(p.nextPayment.tax, monthlyShare(420_000, 12));
  assert.equal(p.nextPayment.hoa, 2_500);
  assert.equal(
    p.nextPayment.total,
    p.nextPayment.payment + p.nextPayment.tax + p.nextPayment.insurance + p.nextPayment.pmi + p.nextPayment.hoa,
  );
  // 2020 rows use the 2020 costs.
  assert.equal(p.rows[0].tax, monthlyShare(360_000, 2));
  assert.equal(p.payoffDate, "2050-01-01");
  assert.equal(p.monthsSaved, 0);
  assert.equal(p.postPayoffMonthly, 35_000 + 12_000 + 2_500);
  assert.equal(p.interestPaid + p.interestRemaining, p.rows.reduce((s, r) => s + r.interest, 0));
});

test("PMI stops on the original schedule at 78%; request date at 80% when earlier", () => {
  const p = buildHomeProjection(home, { today: "2020-03-01" });
  const autoRow = p.contractRows.find((r) => r.balance * 100 <= 22_500_000 * 78);
  assert.equal(p.pmiAutoEndDate, autoRow.date);
  const at = p.rows.findIndex((r) => r.date === autoRow.date);
  assert.equal(p.rows[at].pmi, 9_000);
  assert.equal(p.rows[at + 1].pmi, 0);
  // Without extras, the 80% request date comes before the 78% automatic one.
  assert.ok(p.pmiRequestDate < p.pmiAutoEndDate);

  // Extra principal moves the request date, not the automatic one.
  const fast = buildHomeProjection({ ...home, mortgage: { ...loan30, extra_monthly: 100_000 } }, { today: "2020-03-01" });
  assert.equal(fast.pmiAutoEndDate, p.pmiAutoEndDate);
  assert.ok(fast.pmiRequestDate < p.pmiRequestDate);
});

test("what-if extra applies only to future payments and reports savings", () => {
  const today = "2026-11-28";
  const base = buildHomeProjection(home, { today });
  const whatIf = buildHomeProjection(home, { today, additionalMonthly: 50_000 });
  assert.equal(whatIf.currentBalance, base.currentBalance);
  assert.equal(whatIf.rows.find((r) => r.date === "2026-11-01").extra, 0);
  assert.equal(whatIf.rows.find((r) => r.date === "2026-12-01").extra, 50_000);
  assert.ok(whatIf.monthsSaved > 0);
  assert.ok(whatIf.interestSaved > 0);
  assert.ok(whatIf.payoffDate < base.payoffDate);
});

test("chart series starts at the original principal and ends at payoff", () => {
  const p = buildHomeProjection(home, { today: "2026-11-28", additionalMonthly: 50_000 });
  assert.equal(p.series[0].date, "2020-01-01");
  assert.equal(p.series[0].balance, 20_000_000);
  assert.equal(p.series.length, 361);
  const lastProjected = p.series.findLast((s) => s.balance != null);
  assert.equal(lastProjected.balance, 0);
  assert.equal(p.series.at(-1).contractBalance, 0);
  assert.ok(p.series.filter((s) => s.isFuture).every((s) => s.value === 30_000_000));
});

test("home without a mortgage reports value as equity", () => {
  const p = buildHomeProjection({ purchase_price: 10_000_000, purchase_date: "2020-01-01", costs: [] }, { today: "2026-01-01" });
  assert.equal(p.hasMortgage, false);
  assert.equal(p.equity, 10_000_000);
  assert.equal(p.holdingMonthly, 0);
});

// ── Review regressions: dated events ────────────────────────────────────────

test("events in one period apply in date order: an extra payment after a statement counts", () => {
  const m = {
    ...loan30,
    balance_checkpoints: [{ date: "2022-06-10", balance: 10_000_000 }],
    extra_payments: [{ date: "2022-06-20", amount: 100_000 }],
  };
  const { rows } = buildSchedule(m);
  const june = rows.find((r) => r.date === "2022-06-01");
  assert.equal(june.balance, 9_900_000, "statement, then the later $1,000 payment");
  assert.equal(june.extra, 100_000);
  const july = rows.find((r) => r.date === "2022-07-01");
  assert.equal(july.interest, Math.round(9_900_000 * 0.005), "July interest on $99,000, not $100,000");

  // Reverse order (payment, then a later statement): the statement wins.
  const rev = buildSchedule({
    ...loan30,
    extra_payments: [{ date: "2022-06-10", amount: 100_000 }],
    balance_checkpoints: [{ date: "2022-06-20", balance: 10_000_000 }],
  });
  assert.equal(rev.rows.find((r) => r.date === "2022-06-01").balance, 10_000_000);

  // Same day: the statement reflects that day's payment, so it is not double counted.
  const same = buildSchedule({
    ...loan30,
    extra_payments: [{ date: "2022-06-15", amount: 100_000 }],
    balance_checkpoints: [{ date: "2022-06-15", balance: 10_000_000 }],
  });
  assert.equal(same.rows.find((r) => r.date === "2022-06-01").balance, 10_000_000);
});

test("current balance uses event dates: a later-this-month extra payment is not counted yet", () => {
  const h = { ...home, mortgage: { ...loan30, extra_payments: [{ date: "2026-06-25", amount: 500_000 }] } };
  const before = buildHomeProjection(h, { today: "2026-06-10" });
  const after = buildHomeProjection(h, { today: "2026-06-25" });
  const june = before.rows.find((r) => r.date === "2026-06-01");
  assert.equal(before.currentBalance, june.afterPayment);
  assert.equal(after.currentBalance, june.afterPayment - 500_000);
  assert.equal(before.equity, before.currentValue - june.afterPayment);
});

test("a lump sum later in the month is not shown as paid off early", () => {
  const h = { ...home, mortgage: { ...loan30, balance_checkpoints: [{ date: "2026-05-02", balance: 1_000_000 }],
    extra_payments: [{ date: "2026-06-25", amount: 2_000_000 }] } };
  const p = buildHomeProjection(h, { today: "2026-06-10" });
  assert.ok(p.currentBalance > 0, "still owed on June 10");
  assert.equal(p.payoffDate, "2026-06-25", "paid off on the payment's own date");
  assert.equal(p.payoffRowDate, "2026-06-01");
  assert.equal(buildHomeProjection(h, { today: "2026-06-25" }).currentBalance, 0);
  assert.equal(balanceOn(buildSchedule(h.mortgage), "2026-06-24"), p.currentBalance);
});

test("extra payments before the first payment reduce the starting balance in order", () => {
  const s = buildSchedule({
    ...loan30,
    balance_checkpoints: [{ date: "2020-01-05", balance: 19_500_000 }],
    extra_payments: [{ date: "2020-01-20", amount: 500_000 }],
  });
  assert.equal(s.startBalance, 19_000_000);
  assert.equal(balanceOn(s, "2020-01-10"), 19_500_000);
  assert.equal(balanceOn(s, "2019-12-31"), 20_000_000);
});

test("a slow but amortizing loan is 'beyond' the horizon, not 'never'", () => {
  // $200k at 6%: $1,001/mo covers $1,000 interest and pays off in ~115 years.
  const slow = buildSchedule({ ...loan30, monthly_pi_override: 100_100 });
  assert.equal(slow.status, "beyond");
  assert.equal(slow.paidOff, false);
  const stalled = buildSchedule({ ...loan30, monthly_pi_override: 50_000 });
  assert.equal(stalled.status, "stalled");

  const h = { ...home, mortgage: { ...loan30, monthly_pi_override: 100_100 } };
  const p = buildHomeProjection(h, { today: "2026-11-28" });
  assert.equal(p.neverPaysOff, false);
  assert.equal(p.beyondHorizon, true);
  assert.equal(p.horizonDate, slow.rows.at(-1).date);
  assert.equal(p.payoffDate, null);
});
