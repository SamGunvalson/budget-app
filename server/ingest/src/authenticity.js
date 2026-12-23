// Decide whether an alert really came from the bank it claims to be from.
//
// Anyone can send mail with "From: alerts@bank.com", and a Gmail filter on the
// From address would label it. So we only trust the verdict Gmail itself
// recorded: the topmost Authentication-Results header, stamped by
// mx.google.com. A sender can include their own forged Authentication-Results
// header, but Gmail adds its header above everything the sender wrote, so a
// forged one is never on top.

import { headerValue, headerValues } from "./mime.js";

const TRUSTED_AUTHSERV_ID = "mx.google.com";

export function addressDomain(fromHeader) {
  if (!fromHeader) return null;
  const angle = /<([^>]+)>/.exec(fromHeader);
  const address = (angle ? angle[1] : fromHeader).trim();
  const at = address.lastIndexOf("@");
  return at > 0 ? address.slice(at + 1).toLowerCase().replace(/[>\s]+$/, "") : null;
}

/** True when `domain` equals `orgDomain` or is a subdomain of it. */
export function withinDomain(domain, orgDomain) {
  if (!domain) return false;
  const d = domain.toLowerCase();
  const o = orgDomain.toLowerCase();
  return d === o || d.endsWith(`.${o}`);
}

/**
 * Parse Gmail's own Authentication-Results verdict.
 * @returns {{ trusted: boolean, dkimPassDomains: string[], dmarcPass: boolean, dmarcFrom: string|null }}
 */
export function readAuthResults(headers) {
  const top = headerValues(headers, "authentication-results")[0];
  const empty = { trusted: false, dkimPassDomains: [], dmarcPass: false, dmarcFrom: null };
  if (!top) return empty;
  const authservId = top.split(";")[0].trim().toLowerCase();
  if (authservId !== TRUSTED_AUTHSERV_ID) return empty;

  const dkimPassDomains = [];
  for (const clause of top.split(";").slice(1)) {
    const c = clause.trim();
    if (!/^dkim=pass\b/i.test(c)) continue;
    const m = /header\.(?:d=|i=@?)([a-z0-9.-]+)/i.exec(c);
    if (m) dkimPassDomains.push(m[1].toLowerCase());
  }
  const dmarc = /(?:^|;)\s*dmarc=(\w+)[^;]*?header\.from=([a-z0-9.-]+)/i.exec(top);
  return {
    trusted: true,
    dkimPassDomains,
    dmarcPass: !!dmarc && dmarc[1].toLowerCase() === "pass",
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
  return withinDomain(addressDomain(email.from ?? headerValue(email.headers, "from")), orgDomain);
}
