// Ingest service logic with fakes for Gmail, the database and the state store.
// No network, no database, no `pg` import.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { configProblems, loadConfig, parseRescanDays, userStatusProblem } from "../src/config.js";
import { createDb, poolOptions } from "../src/db.js";
import { createGmailClient, HistoryExpiredError } from "../src/gmail.js";
import { categoryHints } from "../src/hints.js";
import {
  buildAuthUrl,
  createAccessTokenSource,
  createPkce,
  exchangeCode,
  GMAIL_SCOPE,
  parseRedirectInput,
  ReauthorizeError,
} from "../src/oauth.js";
import { isHealthy, pollOnce } from "../src/worker.js";

const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
const raw = (eml) => Buffer.from(eml, "utf8").toString("base64url");
const LABEL = "Label_7";
const USER = "4a1d9c62-8b7e-4f0a-9c3d-2e5f6a7b8c9d";

function fakeGmail(messages, { history, historyError } = {}) {
  const calls = { list: [], history: [], info: [], get: [], position: 0 };
  return {
    calls,
    findLabelId: async () => LABEL,
    getHistoryId: async () => {
      calls.position += 1;
      return "900";
    },
    listLabelMessageIds: async (labelId, q) => {
      calls.list.push({ labelId, q });
      return Object.keys(messages);
    },
    listLabelHistory: async (labelId, start) => {
      calls.history.push({ labelId, start });
      if (historyError) throw historyError;
      return history;
    },
    getMessageInfo: async (id) => {
      calls.info.push(id);
      const msg = messages[id];
      return msg ? { id, labelIds: msg.labelIds, sizeEstimate: msg.sizeEstimate } : null;
    },
    getRawMessage: async (id) => {
      calls.get.push(id);
      return messages[id] ?? null;
    },
  };
}

function fakeDb({ ingestError, userStatus = "enabled" } = {}) {
  const calls = { ingest: [], bills: [], events: [] };
  return {
    calls,
    userStatus: async () => userStatus,
    ingestAlert: async (a) => {
      calls.ingest.push(a);
      if (ingestError) throw ingestError;
      return { status: "imported", duplicate: false, transaction_id: "t1" };
    },
    ingestBill: async (b) => {
      calls.bills.push(b);
      return { status: "unmapped_bill", duplicate: false, transaction_id: null };
    },
    recordEvent: async (e) => {
      calls.events.push(e);
    },
  };
}

function fakeStore(initial = {}) {
  let state = initial;
  return {
    loadState: () => state,
    saveState: (s) => {
      state = s;
    },
    get state() {
      return state;
    },
  };
}

const config = { gmailLabel: "budget-alerts", initialLookbackDays: 3, pollSeconds: 60 };
const labelled = (eml) => ({ labelIds: [LABEL, "INBOX"], raw: raw(eml), sizeEstimate: eml.length });

// ── Worker ─────────────────────────────────────────────────────────────────

test("first poll scans the label, imports alerts and saves the history position", async () => {
  const gmail = fakeGmail({ "18c1": labelled(fixture("wellsfargo-purchase.eml")), "18c2": labelled(fixture("capitalone-purchase.eml")) });
  const db = fakeDb();
  const store = fakeStore();
  const result = await pollOnce({ gmail, db, store, config });

  assert.deepEqual(gmail.calls.list, [{ labelId: LABEL, q: "newer_than:3d" }]);
  assert.equal(result.processed, 2);
  assert.deepEqual(result.outcomes, { imported: 2 });
  assert.deepEqual(db.calls.ingest[0], {
    messageId: "18c1",
    issuer: "wellsfargo",
    cardLast4: "1234",
    amountCents: 123456,
    transactionDate: "2026-01-15",
    merchant: "Example Hardware",
    hints: ["Home Improvement", "Home Maintenance", "Home", "Household"],
  });
  assert.equal(db.calls.ingest[1].hints[0], "Dining Out");
  assert.equal(store.state.historyId, "900");
  assert.ok(store.state.lastSuccessAt);
});

test("a bill goes to the bill function, not the card one", async () => {
  const db = fakeDb();
  const result = await pollOnce({ gmail: fakeGmail({ b1: labelled(fixture("xcelenergy-bill.eml")) }), db, store: fakeStore(), config });
  assert.deepEqual(result.outcomes, { unmapped_bill: 1 });
  assert.equal(db.calls.ingest.length, 0);
  assert.deepEqual(db.calls.bills, [{
    messageId: "b1", issuer: "xcelenergy", accountLast4: "4321", amountCents: 4567, dueDate: "2026-01-28", biller: "Xcel Energy",
  }]);
});

test("later polls read label history and skip anything without the label", async () => {
  const gmail = fakeGmail(
    { a1: { labelIds: ["INBOX"], raw: raw(fixture("wellsfargo-purchase.eml")), sizeEstimate: 10 } },
    { history: { ids: ["a1", "missing"], historyId: "950" } },
  );
  const db = fakeDb();
  const store = fakeStore({ historyId: "900" });
  const result = await pollOnce({ gmail, db, store, config });

  assert.deepEqual(gmail.calls.history, [{ labelId: LABEL, start: "900" }]);
  assert.deepEqual(result.outcomes, { not_labelled: 1, gone: 1 });
  assert.equal(db.calls.ingest.length + db.calls.events.length, 0);
  assert.deepEqual(gmail.calls.get, [], "content must not be downloaded without the label");
  assert.equal(store.state.historyId, "950");
});

test("a label removed between the check and the download still stops the import", async () => {
  const gmail = fakeGmail({ a1: labelled(fixture("wellsfargo-purchase.eml")) });
  gmail.getRawMessage = async () => ({ ...labelled(fixture("wellsfargo-purchase.eml")), labelIds: ["INBOX"] });
  const db = fakeDb();
  const result = await pollOnce({ gmail, db, store: fakeStore(), config });
  assert.deepEqual(result.outcomes, { not_labelled: 1 });
  assert.equal(db.calls.ingest.length, 0);
});

test("while import is off nothing is read and the position moves past those alerts", async () => {
  const gmail = fakeGmail({ a1: labelled(fixture("wellsfargo-purchase.eml")) }, { history: { ids: ["a1"], historyId: "850" } });
  const store = fakeStore({ historyId: "800" });
  const logs = [];
  const args = { gmail, db: fakeDb({ userStatus: "disabled" }), store, config, cache: {}, log: (level, m) => logs.push([level, m]) };
  assert.deepEqual(await pollOnce(args), { processed: 0, outcomes: {} });
  await pollOnce(args);
  assert.deepEqual([gmail.calls.list, gmail.calls.history, gmail.calls.info, gmail.calls.get], [[], [], [], []]);
  assert.equal(store.state.historyId, "900");
  assert.ok(store.state.lastSuccessAt);
  assert.equal(logs.length, 1, "logged on change, not every poll");

  gmail.listLabelHistory = async (_, start) => ({ ids: [], historyId: start });
  await pollOnce({ ...args, db: fakeDb() });
  assert.equal(store.state.historyId, "900");
  await assert.rejects(pollOnce({ ...args, rescanDays: 5 }), /switched off/);
});

test("import off before the first run keeps the normal first lookback", async () => {
  const gmail = fakeGmail({});
  const store = fakeStore({ firstPollAt: daysAgo(10) });
  await pollOnce({ gmail, db: fakeDb({ userStatus: "disabled" }), store, config });
  assert.equal(gmail.calls.position, 0);
  assert.equal(store.state.historyId, undefined);
  await pollOnce({ gmail, db: fakeDb(), store, config });
  assert.deepEqual(gmail.calls.list, [{ labelId: LABEL, q: "newer_than:3d" }]);
});

test("a user with no settings leaves Gmail and the saved position untouched", async () => {
  const gmail = fakeGmail({});
  const store = fakeStore({ historyId: "800" });
  await pollOnce({ gmail, db: fakeDb({ userStatus: "not_set_up" }), store, config });
  assert.equal(gmail.calls.position, 0);
  assert.deepEqual(store.state, { historyId: "800" });
});

test("expired history position falls back to a 7-day label scan", async () => {
  const gmail = fakeGmail({}, { historyError: new HistoryExpiredError() });
  const store = fakeStore({ historyId: "1" });
  await pollOnce({ gmail, db: fakeDb(), store, config });
  assert.deepEqual(gmail.calls.list, [{ labelId: LABEL, q: "newer_than:7d" }]);
  assert.equal(store.state.historyId, "900");
});

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000 + 60_000).toISOString();

test("recovery from an expired position covers the whole outage", async () => {
  const gmail = fakeGmail({}, { historyError: new HistoryExpiredError() });
  await pollOnce({ gmail, db: fakeDb(), store: fakeStore({ historyId: "1", lastSuccessAt: daysAgo(30) }), config });
  assert.deepEqual(gmail.calls.list, [{ labelId: LABEL, q: "newer_than:31d" }]);
});

test("a slow first save does not widen the first scan", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-20T12:00:00Z") });
  const gmail = fakeGmail({});
  const store = fakeStore();
  const { saveState } = store;
  store.saveState = (s) => {
    saveState(s);
    t.mock.timers.tick(5);
  };
  await pollOnce({ gmail, db: fakeDb(), store, config });
  assert.deepEqual(gmail.calls.list, [{ labelId: LABEL, q: "newer_than:3d" }]);
});

test("a first poll that keeps failing still covers alerts since it began", async () => {
  const gmail = fakeGmail({ d1: labelled(fixture("capitalone-purchase.eml")) });
  const store = fakeStore();
  const down = fakeDb({ ingestError: Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }) });
  await assert.rejects(pollOnce({ gmail, db: down, store, config }), /connection refused/);
  assert.ok(store.state.firstPollAt);
  assert.equal(store.state.historyId, undefined);

  const later = fakeGmail({});
  await pollOnce({ gmail: later, db: fakeDb(), store: fakeStore({ firstPollAt: daysAgo(4) }), config });
  assert.deepEqual(later.calls.list, [{ labelId: LABEL, q: "newer_than:7d" }]);
});

test("a rescan re-reads the label without moving the saved position", async () => {
  const gmail = fakeGmail({ "18c1": labelled(fixture("wellsfargo-purchase.eml")) });
  const store = fakeStore({ historyId: "800", lastSuccessAt: "2026-01-01T00:00:00Z" });
  const result = await pollOnce({ gmail, db: fakeDb(), store, config, rescanDays: 14 });
  assert.deepEqual(gmail.calls.list, [{ labelId: LABEL, q: "newer_than:14d" }]);
  assert.deepEqual(result.outcomes, { imported: 1 });
  assert.deepEqual(store.state, { historyId: "800", lastSuccessAt: "2026-01-01T00:00:00Z" });
});

test("rescan arguments are validated", () => {
  assert.equal(parseRescanDays([]), null);
  assert.equal(parseRescanDays(["--days", "14"]), 14);
  for (const args of [["--days"], ["--days", "0"], ["--days", "366"], ["--days", "x"], ["14"], ["--days", "1", "2"]]) {
    assert.throws(() => parseRescanDays(args), /Usage: once/, args.join(" "));
  }
});

test("non-alerts and spoofed alerts are logged, not imported", async () => {
  const spoofed = fixture("wellsfargo-purchase.eml").replace("dkim=pass", "dkim=fail");
  const other = fixture("capitalone-purchase.eml").replace(/capitalone@notification\.capitalone\.com/, "news@shop.example");
  const gmail = fakeGmail({ b1: labelled(spoofed), b2: labelled(other), b3: labelled("not an email at all") });
  const db = fakeDb();
  await pollOnce({ gmail, db, store: fakeStore(), config });
  assert.equal(db.calls.ingest.length, 0);
  assert.deepEqual(db.calls.events, [
    { messageId: "b1", status: "rejected", reason: "sender_not_authenticated", issuer: "wellsfargo" },
    { messageId: "b2", status: "skipped", reason: "unsupported_sender", issuer: undefined },
    { messageId: "b3", status: "skipped", reason: "unsupported_sender", issuer: undefined },
  ]);
});

test("an alert the database rejects as invalid is logged and the poll continues", async () => {
  const gmail = fakeGmail({ c1: labelled(fixture("capitalone-purchase.eml")) });
  const db = fakeDb({ ingestError: Object.assign(new Error("Invalid card alert."), { code: "22023" }) });
  const store = fakeStore();
  const result = await pollOnce({ gmail, db, store, config });
  assert.deepEqual(result.outcomes, { failed: 1 });
  assert.deepEqual(db.calls.events, [{ messageId: "c1", status: "failed", reason: "invalid_alert", issuer: "capitalone" }]);
  assert.equal(store.state.historyId, "900");
});

test("a database outage stops the poll without advancing the history position", async () => {
  const gmail = fakeGmail({ d1: labelled(fixture("capitalone-purchase.eml")) });
  const db = fakeDb({ ingestError: Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }) });
  const store = fakeStore({ historyId: "800" });
  gmail.listLabelHistory = async () => ({ ids: ["d1"], historyId: "950" });
  await assert.rejects(pollOnce({ gmail, db, store, config }), /connection refused/);
  assert.equal(store.state.historyId, "800");
});

test("oversized messages are not parsed", async () => {
  const gmail = fakeGmail({ e1: { labelIds: [LABEL], raw: "", sizeEstimate: 5 * 1024 * 1024 } });
  const db = fakeDb();
  await pollOnce({ gmail, db, store: fakeStore(), config });
  assert.deepEqual(db.calls.events, [{ messageId: "e1", status: "failed", reason: "message_too_large" }]);
  assert.deepEqual(gmail.calls.get, []);
});

test("health requires a recent successful poll", () => {
  const now = Date.parse("2026-12-23T12:00:00Z");
  assert.equal(isHealthy({}, 60, now), false);
  assert.equal(isHealthy({ lastSuccessAt: "2026-12-23T11:55:00Z" }, 60, now), true);
  assert.equal(isHealthy({ lastSuccessAt: "2026-12-23T11:40:00Z" }, 60, now), false);
});

// ── Gmail client ───────────────────────────────────────────────────────────

function fakeFetch(routes) {
  const seen = [];
  const impl = async (url, init) => {
    const u = new URL(url);
    seen.push({ path: u.pathname.replace("/gmail/v1/users/me", ""), params: u.searchParams, auth: init?.headers?.Authorization });
    const route = routes.shift();
    return { ok: route.status < 400, status: route.status, json: async () => route.body };
  };
  impl.seen = seen;
  return impl;
}

const staticTokens = () => {
  let n = 0;
  return { get: async () => `tok${n}`, invalidate: () => { n += 1; } };
};

test("history listing filters to the label and follows pages", async () => {
  const fetchImpl = fakeFetch([
    { status: 200, body: { history: [{ messagesAdded: [{ message: { id: "m1", labelIds: [LABEL] } }, { message: { id: "m2", threadId: "t2" } }] }], nextPageToken: "p2", historyId: "10" } },
    { status: 200, body: { history: [{ labelsAdded: [{ message: { id: "m3" }, labelIds: [LABEL] }] }], historyId: "12" } },
  ]);
  const gmail = createGmailClient({ tokens: staticTokens(), fetchImpl });
  const result = await gmail.listLabelHistory(LABEL, "5");
  assert.deepEqual(result, { ids: ["m1", "m2", "m3"], historyId: "12" });
  assert.equal(fetchImpl.seen[0].params.get("labelId"), LABEL);
  assert.deepEqual(fetchImpl.seen[0].params.getAll("historyTypes"), ["messageAdded", "labelAdded"]);
  assert.equal(fetchImpl.seen[1].params.get("pageToken"), "p2");
});

test("the label check asks Gmail for labels and size only", async () => {
  const fetchImpl = fakeFetch([{ status: 200, body: { id: "m1", labelIds: [LABEL], sizeEstimate: 12 } }, { status: 404, body: {} }]);
  const gmail = createGmailClient({ tokens: staticTokens(), fetchImpl });
  assert.deepEqual(await gmail.getMessageInfo("m1"), { id: "m1", labelIds: [LABEL], sizeEstimate: 12 });
  assert.equal(fetchImpl.seen[0].params.get("format"), "minimal");
  assert.equal(fetchImpl.seen[0].params.get("fields"), "id,labelIds,sizeEstimate");
  assert.equal(await gmail.getMessageInfo("m2"), null);
});

test("listings read every page of a large backlog", async () => {
  const PAGES = 7;
  const fetchImpl = async (url) => {
    const page = Number(url.searchParams.get("pageToken") ?? 0);
    const ids = Array.from({ length: 100 }, (_, i) => `${page}-${i}`);
    const body = {
      historyId: "999",
      history: [{ messagesAdded: ids.map((id) => ({ message: { id, labelIds: [LABEL] } })) }],
      messages: ids.map((id) => ({ id })),
      ...(page + 1 < PAGES ? { nextPageToken: String(page + 1) } : {}),
    };
    return { ok: true, status: 200, json: async () => body };
  };
  const gmail = createGmailClient({ tokens: staticTokens(), fetchImpl });
  assert.equal((await gmail.listLabelHistory(LABEL, "5")).ids.length, 700);
  assert.equal((await gmail.listLabelMessageIds(LABEL, "newer_than:7d")).length, 700);
});

test("expired history maps to HistoryExpiredError; 401 refreshes the token once", async () => {
  const expired = createGmailClient({ tokens: staticTokens(), fetchImpl: fakeFetch([{ status: 404, body: {} }]) });
  await assert.rejects(expired.listLabelHistory(LABEL, "1"), HistoryExpiredError);

  const fetchImpl = fakeFetch([{ status: 401, body: {} }, { status: 200, body: { historyId: "77" } }]);
  const gmail = createGmailClient({ tokens: staticTokens(), fetchImpl });
  assert.equal(await gmail.getHistoryId(), "77");
  assert.deepEqual(fetchImpl.seen.map((s) => s.auth), ["Bearer tok0", "Bearer tok1"]);
});

test("missing label gives a clear error", async () => {
  const gmail = createGmailClient({ tokens: staticTokens(), fetchImpl: fakeFetch([{ status: 200, body: { labels: [{ id: "X", name: "Other" }] } }]) });
  await assert.rejects(gmail.findLabelId("budget-alerts"), /label "budget-alerts" was not found/);
});

// ── OAuth ──────────────────────────────────────────────────────────────────

test("auth URL asks for read-only Gmail with PKCE and offline access", () => {
  const { challenge, state } = createPkce();
  const url = new URL(buildAuthUrl({ clientId: "cid", redirectUri: "http://127.0.0.1:8765", challenge, state }));
  assert.equal(url.searchParams.get("scope"), GMAIL_SCOPE);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("access_type"), "offline");
  assert.equal(url.searchParams.get("state"), state);
});

test("pasted redirect address yields the code only for the matching attempt", () => {
  assert.equal(parseRedirectInput("http://127.0.0.1:8765/?state=s1&code=abc&scope=x", "s1"), "abc");
  assert.equal(parseRedirectInput("  rawcode  ", "s1"), "rawcode");
  assert.throws(() => parseRedirectInput("http://127.0.0.1:8765/?state=other&code=abc", "s1"), /different sign-in/);
  assert.throws(() => parseRedirectInput("http://127.0.0.1:8765/?error=access_denied&state=s1", "s1"), /access_denied/);
});

test("code exchange requires a refresh token and the Gmail scope", async () => {
  const reply = (body) => async () => ({ ok: true, status: 200, json: async () => body });
  const args = { clientId: "c", clientSecret: "s", redirectUri: "r", code: "x", verifier: "v" };
  assert.deepEqual(
    await exchangeCode({ ...args, fetchImpl: reply({ refresh_token: "rt", scope: GMAIL_SCOPE }) }),
    { refresh_token: "rt", scope: GMAIL_SCOPE },
  );
  await assert.rejects(exchangeCode({ ...args, fetchImpl: reply({ scope: GMAIL_SCOPE }) }), /refresh token/);
  await assert.rejects(exchangeCode({ ...args, fetchImpl: reply({ refresh_token: "rt", scope: "openid" }) }), /not granted/);
});

test("access tokens are cached, and a revoked grant asks to re-authorize", async () => {
  let calls = 0;
  let now = 0;
  const source = createAccessTokenSource({
    clientId: "c",
    clientSecret: "s",
    loadToken: () => ({ refresh_token: "rt" }),
    now: () => now,
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ access_token: `a${calls}`, expires_in: 3600 }) };
    },
  });
  assert.equal(await source.get(), "a1");
  assert.equal(await source.get(), "a1");
  now = 3600 * 1000;
  assert.equal(await source.get(), "a2");

  const revoked = createAccessTokenSource({
    clientId: "c",
    clientSecret: "s",
    loadToken: () => ({ refresh_token: "rt" }),
    fetchImpl: async () => ({ ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) }),
  });
  await assert.rejects(revoked.get(), ReauthorizeError);
  const missing = createAccessTokenSource({ clientId: "c", clientSecret: "s", loadToken: () => null });
  await assert.rejects(missing.get(), ReauthorizeError);
});

// ── Hints and config ───────────────────────────────────────────────────────

test("category hints prefer the most specific keyword", () => {
  assert.deepEqual(categoryHints("Uber Eats").slice(0, 2), ["Dining Out", "Restaurants"]);
  assert.equal(categoryHints("UBER *TRIP").includes("Transportation"), true);
  assert.equal(categoryHints("Uber").includes("Dining Out"), false);
  assert.deepEqual(categoryHints("Barnes Noble"), []);
  assert.deepEqual(categoryHints(""), []);
  assert.ok(categoryHints("SQ *BLUE BOTTLE COFFEE").includes("Dining Out"));
});

test("a longer keyword replaces the shorter one inside it", () => {
  assert.deepEqual(categoryHints("HOLIDAY INN EXPRESS"), ["Travel"]);
  assert.equal(categoryHints("HOLIDAY STATIONS 0123")[0], "Gas");
  assert.equal(categoryHints("Uber Eats").includes("Transportation"), false);
});

test("the setup check explains a user that ingest would refuse", async () => {
  const seen = [];
  const pool = { query: async (sql, params) => { seen.push([sql, params]); return { rows: [{ status: "disabled" }] }; } };
  const status = await createDb(pool, USER).userStatus();
  assert.deepEqual(seen, [["SELECT ingest.user_status($1) AS status", [USER]]]);
  assert.match(userStatusProblem(status), /switched off/);
  assert.match(userStatusProblem("not_set_up"), /INGEST_USER_ID/);
  assert.equal(userStatusProblem("enabled"), null);
});

test("database connections and queries time out", () => {
  const options = poolOptions("postgres://x", 2);
  assert.ok(options.connectionTimeoutMillis > 0 && options.query_timeout > 0);
});

test("config validation names what is missing", () => {
  const empty = loadConfig({});
  assert.equal(empty.gmailLabel, "budget-alerts");
  assert.equal(empty.pollSeconds, 60);
  assert.deepEqual(configProblems(empty, { database: true, google: true, user: true }), [
    "GOOGLE_CLIENT_ID is required",
    "GOOGLE_CLIENT_SECRET is required",
    "DATABASE_URL is required",
    "INGEST_USER_ID must be your budget app user id (a UUID)",
  ]);
  const full = loadConfig({
    DATABASE_URL: "postgres://x",
    INGEST_USER_ID: USER.toUpperCase(),
    GOOGLE_CLIENT_ID: "c",
    GOOGLE_CLIENT_SECRET: "s",
    POLL_INTERVAL_SECONDS: "1",
  });
  assert.equal(full.pollSeconds, 15);
  assert.equal(full.userId, USER);
  assert.deepEqual(configProblems(full, { database: true, google: true, user: true }), []);
});
