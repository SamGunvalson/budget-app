// Wells Fargo "You made a purchase" card alert (HTML only).
//
//   You made a purchase of $12.34
//   with credit card ...1234
//   Merchant: STORE NAME #123 in CITY, ST, USA
//   Date: 01/15/2026

import { normalizeMerchant, parseAmountCents, parseUsDate } from "../values.js";

export const issuer = "wellsfargo";
export const orgDomains = ["wellsfargo.com"];

export function parse(text) {
  const amount = /You made a purchase of \$?\s*([\d,]+(?:\.\d{2})?)/i.exec(text);
  if (!amount) return null;

  const card = /with (credit|debit) card \.{2,}\s*(\d{4})\b/i.exec(text);
  const merchantLine = /^Merchant:\s*(.+)$/im.exec(text);
  const date = /^Date:\s*(\d{1,2}\/\d{1,2}\/\d{4})\s*$/im.exec(text);
  if (!card || !merchantLine || !date) return null;

  // Strip a trailing " in CITY, ST, COUNTRY" location when present.
  const rawMerchant = merchantLine[1].trim();
  const located = /^(.*\S)\s+in\s+[^,]+,\s*[A-Z]{2},\s*[A-Z]{2,3}$/.exec(rawMerchant);
  const merchant = normalizeMerchant(located ? located[1] : rawMerchant);

  const amountCents = parseAmountCents(amount[1]);
  const transactionDate = parseUsDate(date[1]);
  if (!amountCents || !transactionDate || !merchant.name) return null;

  return {
    kind: "purchase",
    cardLast4: card[2],
    amountCents,
    transactionDate,
    merchant: merchant.name,
    merchantKey: merchant.key,
    rawMerchant,
  };
}
