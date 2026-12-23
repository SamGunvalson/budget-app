// Turn alert HTML into plain lines of text, and normalize alert text, so
// parsers can match on readable sentences instead of markup.

const NAMED_ENTITIES = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  rsquo: "\u2019",
  lsquo: "\u2018",
  rdquo: "\u201d",
  ldquo: "\u201c",
  ndash: "\u2013",
  mdash: "\u2014",
  copy: "\u00a9",
  reg: "\u00ae",
  trade: "\u2122",
  zwnj: "",
  zwj: "",
};

export function decodeEntities(str) {
  return str.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
    if (code[0] === "#") {
      const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    }
    const named = NAMED_ENTITIES[code.toLowerCase()];
    return named ?? whole;
  });
}

/** Collapse whitespace (including NBSP and zero-width chars) per line; drop blank lines. */
export function normalizeText(str) {
  return str
    .replace(/[\u00a0\u2007\u202f]/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[\u2018\u2019]/g, "'")
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

export function htmlToText(html) {
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h[1-6]|li|tr|td|th|table|ul|ol)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, "");
  return normalizeText(decodeEntities(text));
}

/** Readable alert text: prefer the plain-text part, fall back to HTML. */
export function alertText(email) {
  if (email.text && email.text.trim()) return normalizeText(email.text);
  if (email.html) return htmlToText(email.html);
  return "";
}
