// Capital One (including Discover by Capital One) "A new transaction was
// charged to your account" alert. Has a plain-text part:
//
//   About your Discover it Card ending in 1234
//   As requested, we're notifying you that on Feb. 10, 2026, at Example Cafe, a
//   pending authorization or purchase in the amount of $45.67 was placed or
//   charged on your Discover it Card.

import { normalizeMerchant, parseAmountCents, parseMonthNameDate } from "../values.js";

export const issuer = "capitalone";
export const orgDomains = ["capitalone.com"];

export function parse(text) {
  // The sentence may wrap across lines in the plain-text part.
  const flat = text.replace(/\s*\n\s*/g, " ");
  const sentence =
    /on ([A-Za-z]+\.? \d{1,2}, \d{4}), at (.+?), a pending authorization or purchase in the amount of \$?\s*([\d,]+(?:\.\d{2})?) was placed or charged/i.exec(
      flat,
    );
  if (!sentence) return null;
  const card = /Card ending in (\d{4})\b/i.exec(flat);
  if (!card) return null;

  const rawMerchant = sentence[2].trim();
  const merchant = normalizeMerchant(rawMerchant);
  const amountCents = parseAmountCents(sentence[3]);
  const transactionDate = parseMonthNameDate(sentence[1]);
  if (!amountCents || !transactionDate || !merchant.name) return null;

  return {
    kind: "purchase",
    cardLast4: card[1],
    amountCents,
    transactionDate,
    merchant: merchant.name,
    merchantKey: merchant.key,
    rawMerchant,
  };
}
