// Decide whether an alert really came from the bank it claims to be from.
//
// Anyone can send mail with "From: alerts@bank.com", and a Gmail filter on the
// From address would label it. So we only trust the verdict Gmail itself
// recorded: the topmost Authentication-Results header, stamped by
// mx.google.com. A sender can include their own forged Authentication-Results
// header, but Gmail adds its header above everything the sender wrote, so a
// forged one is never on top.

import { headerValues } from "./mime.js";

const TRUSTED_AUTHSERV_ID = "mx.google.com";

/**
 * Domain of the one address in a raw (not RFC 2047 decoded) From header.
 * Display names are sender-chosen text and may imitate an address, as in
 * `"<alerts@bank.com>" <evil@attacker.example>`, so quoted strings and comments
 * are removed first and anything still ambiguous returns null.
 */
export function addressDomain(fromHeader) {
  if (!fromHeader) return null;
  let rest = fromHeader.replace(/"(?:[^"\\]|\\.)*"/g, " ");
  for (let prev = null; prev !== rest; ) {
    prev = rest;
    rest = rest.replace(/\([^()]*\)/g, " ");
  }
  if (/["()]/.test(rest)) return null;
  const angles = [...rest.matchAll(/<([^<>]*)>/g)];
  if (angles.length > 1) return null;
  const address = (angles.length ? angles[0][1] : rest).trim();
  const m = /^[^\s@,;:<>]+@([a-z0-9.-]+)$/i.exec(address);
  return m ? m[1].toLowerCase() : null;
}

/** Domain of the email's From header; null unless there is exactly one. */
export function senderDomain(email) {
  const from = headerValues(email.headers, "from");
  return from.length === 1 ? addressDomain(from[0]) : null;
}

/** True when `domain` equals `orgDomain` or is a subdomain of it. */
export function withinDomain(domain, orgDomain) {
  if (!domain) return false;
  const d = domain.toLowerCase();
  const o = orgDomain.toLowerCase();
  return d === o || d.endsWith(`.${o}`);
}

/**
 * Parse Gmail's own Authentication-Results verdict. Gmail repeats some
 * sender-chosen text in it (the envelope address), which could imitate extra
 * clauses, so a header that is not plainly Gmail's own is not trusted.
 * @returns {{ trusted: boolean, dkimPassDomains: string[], dmarcPass: boolean, dmarcFrom: string|null }}
 */
export function readAuthResults(headers) {
  const top = headerValues(headers, "authentication-results")[0];
  const empty = { trusted: false, dkimPassDomains: [], dmarcPass: false, dmarcFrom: null };
  if (!top) return empty;
  // Injecting a clause needs a quoted envelope address, since an unquoted one
  // cannot hold spaces or semicolons. The only quotes expected are around
  // simple header.* values such as header.b="...".
  // Bounce addresses holding a "=" are quoted too; one made only of plain
  // address characters has no space or semicolon to start a clause with.
  const unquoted = top
    .replace(/\bheader\.\w+="[^";]*"/gi, "")
    .replace(/\bsmtp\.mailfrom="[\w.+=@-]+"/gi, "");
  if (unquoted.includes('"')) return empty;
  const [authservId, ...clauses] = top.split(";").map((part) => part.trim());
  if (authservId.toLowerCase() !== TRUSTED_AUTHSERV_ID) return empty;
  if ((top.match(/header\.from=/gi) ?? []).length > 1) return empty;

  const dkimPassDomains = [];
  let dmarc = null;
  for (const clause of clauses) {
    if (/^dkim=pass\b/i.test(clause)) {
      // header.i is [local-part]@domain; only the part after the last @ counts.
      const m = /\sheader\.(?:d=|i=[^\s;]*@)([a-z0-9.-]+)(?=\s|$)/i.exec(clause);
      if (m) dkimPassDomains.push(m[1].toLowerCase());
    }
    dmarc ??= /^dmarc=(\w+)\b.*\sheader\.from=([a-z0-9.-]+)(?=\s|$)/i.exec(clause);
  }
  return {
    trusted: true,
    dkimPassDomains,
    dmarcPass: dmarc?.[1].toLowerCase() === "pass",
    dmarcFrom: dmarc ? dmarc[2].toLowerCase() : null,
  };
}

/**
 * An email is authentic for `orgDomain` when Gmail recorded DKIM pass for that
 * organization, DMARC pass, and the visible From address belongs to it.
 */
export function isAuthenticFrom(email, orgDomain) {
  const auth = readAuthResults(email.headers);
  if (!auth.trusted || !auth.dmarcPass) return false;
  if (!withinDomain(auth.dmarcFrom, orgDomain)) return false;
  if (!auth.dkimPassDomains.some((d) => withinDomain(d, orgDomain))) return false;
  return withinDomain(senderDomain(email), orgDomain);
}
