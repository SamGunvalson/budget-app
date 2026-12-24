// Pick the issuer parser for an email and run it, but only after confirming
// (via Gmail's authentication verdict) that the email really came from that
// issuer. Pure: no network or database access.

import { isAuthenticFrom, senderDomain, withinDomain } from "../authenticity.js";
import { alertText } from "../text.js";
import * as capitalone from "./capitalone.js";
import * as centerpoint from "./centerpoint.js";
import * as invoicecloud from "./invoicecloud.js";
import * as wellsfargo from "./wellsfargo.js";
import * as xcelenergy from "./xcelenergy.js";

export const PARSERS = [wellsfargo, capitalone, xcelenergy, centerpoint, invoicecloud];

/**
 * @param {ReturnType<import("../mime.js").parseEmail>} email
 * @returns {{ status: "parsed", alert: object }
 *         | { status: "rejected" | "skipped", reason: string, issuer?: string }}
 *   rejected = failed sender authentication (possible spoof);
 *   skipped  = authentic but not a supported alert, or from an unknown sender.
 */
export function parseAlert(email) {
  const fromDomain = senderDomain(email);
  const domainOf = (p) => p.orgDomains.find((d) => withinDomain(fromDomain, d));
  const parser = PARSERS.find(domainOf);
  if (!parser) return { status: "skipped", reason: "unsupported_sender" };
  if (!isAuthenticFrom(email, domainOf(parser))) {
    return { status: "rejected", reason: "sender_not_authenticated", issuer: parser.issuer };
  }
  const result = parser.parse(alertText(email));
  if (!result) return { status: "skipped", reason: "unrecognized_alert", issuer: parser.issuer };
  return { status: "parsed", alert: { issuer: parser.issuer, ...result } };
}
