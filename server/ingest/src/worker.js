// One poll: find messages newly added to the alert label, parse each, and hand
// the result to the database. Dependencies are injected so this file has no
// network or database code of its own.
//
// Ordering guarantee: the saved Gmail history position only advances after
// every message in the batch was recorded. If the database is down, the next
// poll sees the same messages again; the database ignores repeats.

import { parseEmail } from "./mime.js";
import { parseAlert } from "./parsers/index.js";
import { categoryHints } from "./hints.js";
import { HistoryExpiredError } from "./gmail.js";
import { userStatusProblem } from "./config.js";

const MAX_RAW_BYTES = 2 * 1024 * 1024;

// Database errors that mean "this message is bad", not "the database is down".
const PER_MESSAGE_SQLSTATES = new Set([
  "22023", // invalid_parameter_value: alert failed validation (e.g. old date)
  "23514", // check_violation: e.g. account closed between lookup and insert
  "22001", // string_data_right_truncation
]);

export function isPerMessageDbError(err) {
  return PER_MESSAGE_SQLSTATES.has(err?.code);
}

/**
 * Process one Gmail message.
 * @returns {Promise<string>} outcome status for logging
 */
export async function processMessage({ id, gmail, db, labelId }) {
  // Check the label before downloading: only messages that carry it are read.
  const info = await gmail.getMessageInfo(id);
  if (!info) return "gone";
  if (!info.labelIds.includes(labelId)) return "not_labelled";
  if (info.sizeEstimate > MAX_RAW_BYTES) {
    await db.recordEvent({ messageId: id, status: "failed", reason: "message_too_large" });
    return "failed";
  }

  const msg = await gmail.getRawMessage(id);
  if (!msg) return "gone";
  // The label may have been removed since the check above.
  if (!msg.labelIds.includes(labelId)) return "not_labelled";

  if (msg.sizeEstimate > MAX_RAW_BYTES || msg.raw.length > MAX_RAW_BYTES * 1.4) {
    await db.recordEvent({ messageId: id, status: "failed", reason: "message_too_large" });
    return "failed";
  }

  let result;
  try {
    result = parseAlert(parseEmail(Buffer.from(msg.raw, "base64url").toString("utf8")));
  } catch {
    await db.recordEvent({ messageId: id, status: "failed", reason: "parse_error" });
    return "failed";
  }

  if (result.status !== "parsed") {
    await db.recordEvent({ messageId: id, status: result.status, reason: result.reason, issuer: result.issuer });
    return result.status;
  }

  const { alert } = result;
  try {
    const outcome = alert.kind === "bill"
      ? await db.ingestBill({
        messageId: id,
        issuer: alert.issuer,
        accountLast4: alert.accountLast4,
        amountCents: alert.amountCents,
        dueDate: alert.dueDate,
        biller: alert.biller,
      })
      : await db.ingestAlert({
        messageId: id,
        issuer: alert.issuer,
        cardLast4: alert.cardLast4,
        amountCents: alert.amountCents,
        transactionDate: alert.transactionDate,
        merchant: alert.merchant,
        hints: categoryHints(alert.merchant),
      });
    return outcome?.duplicate ? "duplicate" : outcome?.status ?? "imported";
  } catch (err) {
    if (!isPerMessageDbError(err)) throw err;
    await db.recordEvent({ messageId: id, status: "failed", reason: "invalid_alert", issuer: alert.issuer });
    return "failed";
  }
}

/** Whole days from an ISO timestamp to now, rounded up; 0 when missing or invalid. */
function daysSince(iso, now = Date.now()) {
  const ms = now - Date.parse(iso ?? "");
  return ms > 0 ? Math.ceil(ms / 86_400_000) : 0;
}

/**
 * Import is off, so no message is listed or read. Moving the saved position
 * along means alerts from this period are not imported when it is turned on.
 */
async function skipWhileDisabled({ gmail, store }) {
  const { firstPollAt: _, ...state } = store.loadState();
  // Before the first completed poll there is no position to move: the first
  // run still does its usual lookback, counted from when import is turned on.
  const position = state.historyId ? { historyId: await gmail.getHistoryId() } : {};
  store.saveState({ ...state, ...position, lastSuccessAt: new Date().toISOString() });
}

/**
 * Does nothing with Gmail messages unless import is on for the user.
 *
 * `rescanDays` re-reads that many days of the label instead of only new
 * messages, e.g. after a parser fix. It leaves the saved position alone; the
 * database ignores alerts that were already imported.
 * @returns {Promise<{ processed: number, outcomes: Record<string, number> }>}
 */
export async function pollOnce({ gmail, db, store, config, log = () => {}, cache = {}, rescanDays = null }) {
  const userStatus = await db.userStatus();
  const problem = userStatusProblem(userStatus);
  if (problem) {
    if (rescanDays) throw new Error(problem);
    if (cache.userStatus !== userStatus) log("warn", problem);
    cache.userStatus = userStatus;
    // "not_set_up" may be a wrong INGEST_USER_ID, so leave the position alone.
    if (userStatus === "disabled") await skipWhileDisabled({ gmail, store });
    return { processed: 0, outcomes: {} };
  }
  if (cache.userStatus && cache.userStatus !== userStatus) log("info", "email import is on");
  cache.userStatus = userStatus;

  cache.labelId ??= await gmail.findLabelId(config.gmailLabel);
  const labelId = cache.labelId;
  let state = store.loadState();

  let ids;
  let nextHistoryId;
  const fullScan = async (days, reason) => {
    // Read the position first so nothing added during the scan is missed.
    nextHistoryId = await gmail.getHistoryId();
    ids = await gmail.listLabelMessageIds(labelId, `newer_than:${days}d`);
    log("info", `${reason}: scanning the last ${days} day(s) of the label`);
  };

  if (rescanDays) {
    await fullScan(rescanDays, "rescan");
  } else if (!state.historyId) {
    // Remember when polling began, so a retry also covers days of failed first polls.
    const retryDays = daysSince(state.firstPollAt);
    if (!state.firstPollAt) {
      state = { ...state, firstPollAt: new Date().toISOString() };
      store.saveState(state);
    }
    await fullScan(config.initialLookbackDays + retryDays, "first run");
  } else {
    try {
      ({ ids, historyId: nextHistoryId } = await gmail.listLabelHistory(labelId, state.historyId));
    } catch (err) {
      if (!(err instanceof HistoryExpiredError)) throw err;
      // One extra day covers newer_than's rounding.
      await fullScan(Math.max(7, daysSince(state.lastSuccessAt) + 1), "history position expired");
    }
  }

  // Gmail ids grow over time; process oldest first.
  ids = [...new Set(ids)].sort((a, b) => (a.length - b.length) || (a < b ? -1 : a > b ? 1 : 0));

  const outcomes = {};
  for (const id of ids) {
    const outcome = await processMessage({ id, gmail, db, labelId });
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    log("info", `message ${id}: ${outcome}`);
  }

  if (rescanDays) return { processed: ids.length, outcomes };
  store.saveState({ ...state, historyId: nextHistoryId, lastSuccessAt: new Date().toISOString() });
  return { processed: ids.length, outcomes };
}

/** True when the last successful poll is recent enough for a health check. */
export function isHealthy(state, pollSeconds, now = Date.now()) {
  if (!state?.lastSuccessAt) return false;
  const age = now - Date.parse(state.lastSuccessAt);
  return Number.isFinite(age) && age <= Math.max(pollSeconds * 5, 600) * 1000;
}
