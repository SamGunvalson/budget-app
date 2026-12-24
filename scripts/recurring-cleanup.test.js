import { randomUUID } from 'node:crypto';
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SourceTextModule, SyntheticModule } from "node:vm";
import { addDays, format, isAfter, startOfDay } from "date-fns";
import * as cashflowScenario from "../src/utils/cashflowScenario.js";
import * as statementPayments from "../src/utils/statementPayments.js";

const source = readFileSync(new URL("../src/services/recurring.js", import.meta.url), "utf8");

async function loadRecurring({ queries = [], rpcs = [], skipped = [], overrides = {} } = {}) {
  const calls = [];
  const api = {
    from(table) {
      const call = { table, steps: [] };
      calls.push(call);
      const query = {
        then(resolve, reject) {
          assert.ok(queries.length, `Unexpected query on ${table}`);
          return Promise.resolve(queries.shift()).then(resolve, reject);
        },
      };
      for (const method of ["select", "insert", "update", "eq", "in", "is", "not", "gt", "lte", "limit", "ilike", "order", "single", "maybeSingle", "gte", "neq", "or"]) {
        query[method] = (...args) => {
          call.steps.push({ method, args });
          return query;
        };
      }
      return query;
    },
    async rpc(name, args) {
      calls.push({ name, args });
      // Every generation pass reads user-skipped occurrences.
      if (name === "get_skipped_recurring_occurrences") return { data: skipped, error: null };
      assert.ok(rpcs.length, `Unexpected RPC ${name}`);
      return rpcs.shift();
    },
  };
  const dependencies = {
    "./backend": { db: api, getCurrentUser: async () => ({ id: "owner" }) },
    "../utils/ids": { newId: () => randomUUID() },
    "date-fns": { addDays, format, isAfter, startOfDay },
    "../utils/recurringCalculations": {
      getOccurrencesInRange: (template) => template.occurrences || [],
    },
    "./partnerships": { getPartnership: () => null, getPartnerId: () => null },
    "./splitExpenses": { computeShares: () => null, createSplitExpense: () => null },
    "./accounts": { getAccountBalanceHistory: async () => [] },
    "../utils/cashflowScenario": cashflowScenario,
    "../utils/statementPayments": statementPayments,
    ...overrides,
  };
  const module = new SourceTextModule(source);
  await module.link((specifier) => {
    const exports = dependencies[specifier];
    assert.ok(exports, `Unexpected import ${specifier}`);
    return new SyntheticModule(Object.keys(exports), function () {
      for (const [name, value] of Object.entries(exports)) this.setExport(name, value);
    });
  });
  await module.evaluate();
  return { recurring: module.namespace, calls };
}

test("family refresh clears inactive children, resets markers, and then regenerates", async () => {
  const { recurring, calls } = await loadRecurring({
    queries: [
      { data: { id: "child", group_id: "parent" }, error: null },
      { data: [{ id: "child" }, { id: "inactive-child" }], error: null },
      { data: [{ id: "t1" }, { id: "t2" }, { id: "t3" }], error: null },
      { error: null },
      { data: [], error: null },
      { data: [], error: null },
    ],
    // The second RPC fails as on a server without email import; the refresh still succeeds.
    rpcs: [{ data: 3, error: null }, { error: { code: "PGRST202", message: "not found" } }],
  });
  assert.deepEqual(await recurring.refreshRecurringTemplateFamily("child"), {
    cleaned: 3, generated: 0,
  });
  // Cleanup is scoped to the family and starts today (local), so today's
  // stale projection is cleared too. A row whose scheduled date has passed but
  // that was moved to an upcoming date is left out: generation can't recreate it.
  const today = format(startOfDay(new Date()), "yyyy-MM-dd");
  assert.deepEqual(calls[2].steps.find((step) => step.method === "or").args, [
    `recurring_occurrence_date.is.null,recurring_occurrence_date.gte.${today}`,
  ]);
  assert.deepEqual(calls[3], {
    name: "soft_delete_recurring_projections",
    args: {
      p_template_ids: ["parent", "child", "inactive-child"],
      p_transaction_ids: ["t1", "t2", "t3"],
      p_from_date: today,
    },
  });
  assert.equal(calls[4].table, "recurring_templates");
  assert.deepEqual(calls[4].steps[0], {
    method: "update", args: [{ projected_through: null }],
  });
  assert.equal(calls[5].table, "recurring_templates");
  assert.equal(calls[6].table, "transactions");
  assert.equal(calls.at(-1).name, "retry_email_alerts");
  assert.ok(!calls[1].steps.some((step) => step.method === "eq" && step.args[0] === "is_active"));
});

test("failed cleanup propagates the database error without resetting or regenerating", async () => {
  const error = { code: "42501", message: "denied" };
  const { recurring, calls } = await loadRecurring({
    queries: [{ data: null, error: null }, { data: [{ id: "t1" }], error: null }],
    rpcs: [{ error }],
  });
  await assert.rejects(recurring.refreshRecurringTemplateFamily("missing"), (err) => err === error);
  assert.equal(calls.length, 3);
});

test("orphan cleanup deletes only invalid occurrence IDs with a strictly future cutoff", async () => {
  const today = new Date("2026-11-03T00:00:00");
  const { recurring, calls } = await loadRecurring({
    queries: [
      { data: [{
        id: "template", occurrences: [addDays(today, 1)],
      }], error: null },
      { data: [
        { id: "valid", recurring_template_id: "template", transaction_date: "2026-11-10", recurring_occurrence_date: "2026-11-04" },
        // Scheduled in the past, then moved to a bill's due date.
        { id: "moved", recurring_template_id: "template", transaction_date: "2026-11-12", recurring_occurrence_date: "2026-11-01" },
        { id: "orphan", recurring_template_id: "template", transaction_date: "2026-11-05", recurring_occurrence_date: null },
      ], error: null },
    ],
    rpcs: [{ data: 0, error: null }],
  });
  assert.deepEqual(await recurring.cleanupOrphanedProjections({ today }), { cleaned: 0 });
  assert.deepEqual(calls[2], {
    name: "soft_delete_recurring_projections",
    args: {
      p_template_ids: null,
      p_transaction_ids: ["orphan"],
      p_from_date: "2026-11-04",
    },
  });
});

test("orphan cleanup does not issue an unscoped RPC when nothing needs deleting", async () => {
  const { recurring, calls } = await loadRecurring({
    queries: [{ data: [], error: null }, { data: [], error: null }],
  });
  assert.deepEqual(await recurring.cleanupOrphanedProjections(), { cleaned: 0 });
  assert.equal(calls.length, 2);
});

test("recurring service never directly soft-deletes transactions", () => {
  assert.doesNotMatch(source, /deleted_at:\s/);
});

// SVC-5: a split template with a linked account confirms two legs that share
// the template id; only the main leg gets a split, at the transaction's amount.
test("auto-confirm creates one split for the main leg using the transaction amount", async () => {
  const main = {
    id: "main", recurring_template_id: "tpl", transaction_date: "2026-11-01", description: "Rent",
    amount: 7500, category_id: "rent", transfer_group_id: "group", categories: { type: "needs" },
  };
  const companion = {
    ...main, id: "companion", category_id: "xfer", categories: { type: "transfer" },
  };
  const shareCalls = [];
  const splitCalls = [];
  const { recurring, calls } = await loadRecurring({
    queries: [
      { data: [main, companion], error: null },
      { data: [{
        id: "tpl", auto_confirm: true, is_transfer: false, is_split: true, split_method: "equal",
        split_payer: "me", split_partner_share_pct: null, amount: -5000, description: "Rent",
        category_id: "rent",
      }], error: null },
      { data: [main, companion], error: null },
    ],
    overrides: {
      "./partnerships": { getPartnership: async () => ({ id: "partnership" }), getPartnerId: () => "partner" },
      "./splitExpenses": {
        computeShares: (...args) => {
          shareCalls.push(args);
          return { payerShare: 3750, partnerShare: 3750, paidByUserId: "owner" };
        },
        createSplitExpense: async (args) => { splitCalls.push(args); },
      },
    },
  });
  assert.equal(await recurring.autoConfirmDueTransactions(new Date("2026-11-03T00:00:00")), 2);
  assert.equal(splitCalls.length, 1);
  assert.equal(splitCalls[0].transactionId, "main");
  assert.equal(splitCalls[0].totalAmount, 7500);
  assert.equal(shareCalls[0][0], 7500);
  const confirmSelect = calls[2].steps.find((step) => step.method === "select").args[0];
  for (const column of ["amount", "category_id", "transfer_group_id", "categories(type)"]) {
    assert.ok(confirmSelect.includes(column), `confirm select is missing ${column}`);
  }
});

// SVC-6: callers arriving during a run share one follow-up run that starts
// after the in-flight run finishes, instead of receiving its stale result.
test("generation requested mid-run queues exactly one follow-up run", async () => {
  let releaseFirstRun;
  const firstTemplates = new Promise((resolve) => { releaseFirstRun = resolve; });
  const today = new Date("2026-11-03T00:00:00");
  const queries = [firstTemplates, { data: [], error: null }];
  const { recurring, calls } = await loadRecurring({ queries });

  const first = recurring.generateProjectedTransactions({ today });
  const second = recurring.generateProjectedTransactions({ today });
  const third = recurring.generateProjectedTransactions({ today });

  // The edit lands after the first run took its (empty) template snapshot.
  queries.push(
    { data: [{
      id: "tpl", description: "Rent", amount: -5000, is_income: false,
      account_id: "account", category_id: "rent", occurrences: [addDays(today, 1)],
    }], error: null },
    { data: [], error: null },
    { data: [], error: null },
    { data: { id: "created" }, error: null },
    { error: null },
  );
  releaseFirstRun({ data: [], error: null });

  assert.equal((await first).generated, 0);
  const [secondResult, thirdResult] = await Promise.all([second, third]);
  assert.equal(secondResult.generated, 1);
  assert.equal(thirdResult, secondResult);
  const templateReads = calls.filter((call) =>
    call.table === "recurring_templates" && call.steps[0].method === "select");
  assert.equal(templateReads.length, 2);
  assert.equal(queries.length, 0);

  // The guard resets: a later call starts a fresh run.
  queries.push({ data: [], error: null }, { data: [], error: null });
  assert.equal((await recurring.generateProjectedTransactions({ today })).generated, 0);
});

test("an occurrence the user deleted is not regenerated", async () => {
  const today = new Date("2026-11-03T00:00:00");
  const { recurring, calls } = await loadRecurring({
    queries: [
      { data: [{
        id: "tpl", description: "Rent", amount: -5000, is_income: false, account_id: "account",
        category_id: "rent", occurrences: [addDays(today, 1), addDays(today, 2)],
      }], error: null }, // templates
      { data: [], error: null }, // live recurring rows (the deleted one is filtered out)
      { data: [], error: null }, // dedup check
      { data: { id: "created" }, error: null }, // insert
      { error: null }, // projected_through
    ],
    skipped: [{ recurring_template_id: "tpl", occurrence_date: "2026-11-04" }],
  });
  const result = await recurring.generateProjectedTransactions({ today });
  assert.equal(result.generated, 1);
  assert.deepEqual(
    calls.find((call) => call.name === "get_skipped_recurring_occurrences").args,
    { p_from: "2026-11-03" },
  );
  const inserts = calls.filter((call) => call.steps?.some((step) => step.method === "insert"));
  assert.equal(inserts.length, 1);
  const row = [inserts[0].steps.find((step) => step.method === "insert").args[0]].flat()[0];
  assert.equal(row.recurring_occurrence_date, "2026-11-05");
});

test("skipped-occurrence lookup tolerates a backend without the RPC", async () => {
  const missing = { code: "PGRST202", message: "not found" };
  const { recurring } = await loadRecurring({
    overrides: { "./backend": { db: { rpc: async () => ({ data: null, error: missing }) }, getCurrentUser: async () => null } },
  });
  assert.deepEqual(await recurring.fetchSkippedOccurrenceKeys("2026-11-03"), []);
});

// A $800 Visa balance from Nov 3 (nothing in the open cycle), paid by a
// statement-payment template; the Dec 5 due date is the only payment owed.
function statementFixture() {
  const today = new Date("2026-11-17T00:00:00");
  const card = {
    id: "visa", type: "credit_card", statement_close_day: 10, payment_due_day: 5, closed_at: null, is_active: true,
  };
  const series = [];
  for (let d = new Date("2026-09-01T00:00:00"); d <= addDays(today, 90); d = addDays(d, 1)) {
    const date = format(d, "yyyy-MM-dd");
    series.push({ date, balances: { visa: date >= "2026-11-03" ? 80000 : 0 } });
  }
  const template = {
    id: "tpl", description: "Visa payment", account_id: "chk", to_account_id: "visa", to_accounts: card,
    category_id: "cat", amount: -100, is_transfer: true, pays_statement_balance: true, occurrences: [],
  };
  return { today, series, template };
}

test("a deleted statement payment is not recreated while the statement stays unpaid", async () => {
  const { today, series, template } = statementFixture();
  const { recurring, calls } = await loadRecurring({
    queries: [
      { data: [template], error: null }, // templates
      { data: [], error: null }, // existing recurring rows (the deleted legs are filtered out)
      { data: [], error: null }, // card payments
      { data: [], error: null }, // template rows
      // What recreating the payment would consume, so the bug can't hide
      // behind a mock error swallowed by syncStatementPayments.
      { data: [], error: null }, // dedup check
      { data: [{ id: "out" }, { id: "in" }], error: null }, // insert
    ],
    skipped: [{ recurring_template_id: "tpl", occurrence_date: "2026-12-05" }],
    overrides: { "./accounts": { getAccountBalanceHistory: async () => series } },
  });
  assert.equal((await recurring.generateProjectedTransactions({ today })).generated, 0);
  assert.ok(!calls.some((c) => c.steps?.some((step) => step.method === "insert")));
});

test("a statement-payment template creates a pending payment for the closed statement only", async () => {
  const { today, series, template } = statementFixture();
  let balanceArgs;
  const { recurring, calls } = await loadRecurring({
    queries: [
      { data: [template], error: null }, // templates
      { data: [], error: null }, // existing recurring rows
      { data: [], error: null }, // card payments
      { data: [], error: null }, // template rows
      { data: [], error: null }, // dedup check
      { data: [
        { id: "out", is_income: false, amount: 80000 },
        { id: "in", is_income: true, amount: 80000 },
      ], error: null }, // insert
    ],
    overrides: {
      "./accounts": {
        getAccountBalanceHistory: async (args) => { balanceArgs = args; return series; },
      },
    },
  });
  const result = await recurring.generateProjectedTransactions({ today });
  assert.equal(result.generated, 2);
  assert.deepEqual(balanceArgs, { accountIds: ["visa"], startDate: "2026-09-01", endDate: "2027-02-15" });

  const insert = calls.at(-1).steps.find((step) => step.method === "insert").args[0];
  assert.deepEqual(insert.map((row) => [row.account_id, row.amount, row.is_income]), [
    ["chk", 80000, false],
    ["visa", 80000, true],
  ]);
  for (const row of insert) {
    assert.equal(row.status, "pending");
    assert.equal(row.transaction_date, "2026-12-05");
    assert.equal(row.recurring_occurrence_date, "2026-12-05");
    assert.equal(row.recurring_template_id, "tpl");
  }
  // The generic loop must not have projected the template's $1 placeholder.
  assert.equal(calls.filter((c) => c.steps?.some((step) => step.method === "insert")).length, 1);
});
