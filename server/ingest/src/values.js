// Shared value parsing for alert parsers: money, dates, merchant names, bills.

import { decodeEntities } from "./text.js";

/** "$1,234.56" or "1234.56" → 123456 (integer cents). Never goes through floats. */
export function parseAmountCents(str) {
  const m = /^\$?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{2}))?$/.exec(String(str).trim());
  if (!m) return null;
  const cents = Number(m[1].replace(/,/g, "")) * 100 + Number(m[2] ?? "0");
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

function pad2(n) {
  return String(n).padStart(2, "0");
}

function isoDate(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** "01/15/2026" → "2026-01-15" */
export function parseUsDate(str) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(str).trim());
  return m ? isoDate(Number(m[3]), Number(m[1]), Number(m[2])) : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Feb. 10, 2026", "Sept. 3, 2026", "May 1, 2026", "December 9, 2026" → ISO date */
export function parseMonthNameDate(str) {
  const m = /^([A-Za-z]+)\.?\s+(\d{1,2}),\s*(\d{4})$/.exec(String(str).trim());
  if (!m) return null;
  const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) + 1;
  return month ? isoDate(Number(m[3]), month, Number(m[2])) : null;
}

// Card-processor prefixes that hide the real merchant name, e.g. "SQ *BLUE BOTTLE".
const PROCESSOR_PREFIX = /^(?:SQ|TST|SP|PY|PP|PAYPAL|DD|IC)\s*\*\s*/i;

function titleCase(str) {
  return str.toLowerCase().replace(/(^|[\s&/-])([a-z])/g, (_, sep, ch) => sep + ch.toUpperCase());
}

/**
 * Clean a raw merchant string for display and for category learning.
 * @returns {{ name: string, key: string }} name for the payee field; key groups
 *   the same merchant across store numbers and capitalization.
 */
export function normalizeMerchant(raw) {
  let name = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(PROCESSOR_PREFIX, "")
    .replace(/\s*#\s*\d+\s*$/, "")
    .replace(/\s+\d{3,}\s*$/, "")
    .trim();
  if (name && !/[a-z]/.test(name)) name = titleCase(name);
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\d+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { name, key };
}

/**
 * Amount to pay on a bill, in cents. A credit balance ("-$5.00", "–$5.00",
 * "($5.00)", "$5.00CR") or $0.00 means nothing is due and returns 0.
 */
export function parseBillCents(str) {
  const value = decodeEntities(String(str ?? "")).trim();
  if (/^\$?0+(?:\.00)?$/.test(value)) return 0;
  const credit = /^[-\u2010-\u2015\u2212](.+)$/.exec(value) ?? /^\((.+)\)$/.exec(value)
    ?? /^\$[-\u2010-\u2015\u2212](.+)$/.exec(value) ?? /^(.+?)CR$/i.exec(value);
  if (credit) return parseAmountCents(credit[1]) === null ? null : 0;
  return parseAmountCents(value);
}

/** Build a bill result from the raw text of its fields; null if any is missing or unreadable. */
export function billAlert({ biller, account, dueDate, amount }) {
  const digits = String(account ?? "").replace(/\D/g, "");
  const amountCents = parseBillCents(amount);
  const due = parseUsDate(dueDate ?? "");
  const name = String(biller ?? "").trim();
  if (!digits || amountCents === null || !due || !name) return null;
  return { kind: "bill", accountLast4: digits.slice(-4).padStart(4, "0"), amountCents, dueDate: due, biller: name };
}
