// Shared value parsing for alert parsers: money, dates, merchant names.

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

/** "12/22/2026" → "2026-12-22" */
export function parseUsDate(str) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(str).trim());
  return m ? isoDate(Number(m[3]), Number(m[1]), Number(m[2])) : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Nov. 23, 2026", "Sept. 3, 2026", "May 1, 2026", "December 9, 2026" → ISO date */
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
