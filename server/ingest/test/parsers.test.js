// Card-alert parsing. Fixtures are synthetic: they mirror the structure of
// real alerts but contain no real addresses, card numbers or locations.
// Keep it that way — this repository is public.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseEmail, decodeEncodedWords } from "../src/mime.js";
import { readAuthResults } from "../src/authenticity.js";
import { htmlToText } from "../src/text.js";
import { parseAlert } from "../src/parsers/index.js";
import { normalizeMerchant, parseAmountCents, parseMonthNameDate, parseUsDate } from "../src/values.js";

const fixture = (name) => readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)), "utf8");
const WF = fixture("wellsfargo-purchase.eml");
const C1 = fixture("capitalone-purchase.eml");

test("Wells Fargo purchase alert parses", () => {
  const result = parseAlert(parseEmail(WF));
  assert.deepEqual(result, {
    status: "parsed",
    alert: {
      issuer: "wellsfargo",
      kind: "purchase",
      cardLast4: "1234",
      amountCents: 136234,
      transactionDate: "2026-12-22",
      merchant: "The Home Depot",
      merchantKey: "the home depot",
      rawMerchant: "THE HOME DEPOT #1234 in SPRINGFIELD, IL, USA",
    },
  });
});

test("Capital One purchase alert parses from the plain-text part", () => {
  const result = parseAlert(parseEmail(C1));
  assert.deepEqual(result, {
    status: "parsed",
    alert: {
      issuer: "capitalone",
      kind: "purchase",
      cardLast4: "5678",
      amountCents: 824,
      transactionDate: "2026-11-23",
      merchant: "Uber Eats",
      merchantKey: "uber eats",
      rawMerchant: "Uber Eats",
    },
  });
});

test("Capital One alert parses from HTML when there is no plain-text part", () => {
  const email = { ...parseEmail(C1), text: null };
  const result = parseAlert(email);
  assert.equal(result.status, "parsed");
  assert.equal(result.alert.amountCents, 824);
  assert.equal(result.alert.cardLast4, "5678");
});

test("CRLF line endings parse the same", () => {
  const crlf = parseAlert(parseEmail(WF.replace(/\n/g, "\r\n")));
  assert.equal(crlf.status, "parsed");
  assert.equal(crlf.alert.amountCents, 136234);
});

test("encoded subject is decoded", () => {
  assert.equal(parseEmail(WF).subject, "You made a purchase over\u00a0$1.00");
  assert.equal(decodeEncodedWords("=?UTF-8?B?SGVsbG8=?= =?UTF-8?Q?_world?="), "Hello world");
});

test("HTML conversion drops Outlook-only duplicates, styles and entities", () => {
  const text = htmlToText(parseEmail(WF).html);
  assert.equal(text.match(/with credit card/g).length, 1);
  assert.doesNotMatch(text, /text-align|&nbsp;|\u00a0/);
});

// ── Spoofing ──────────────────────────────────────────────────────────────

test("DKIM failure is rejected", () => {
  const spoofed = WF.replace("dkim=pass header.i=@notify.wellsfargo.com", "dkim=fail header.i=@notify.wellsfargo.com");
  assert.deepEqual(parseAlert(parseEmail(spoofed)), {
    status: "rejected",
    reason: "sender_not_authenticated",
    issuer: "wellsfargo",
  });
});

test("DMARC failure is rejected", () => {
  const spoofed = C1.replace("dmarc=pass", "dmarc=fail");
  assert.equal(parseAlert(parseEmail(spoofed)).status, "rejected");
});

test("a forged Authentication-Results header below Gmail's is ignored", () => {
  const forged = WF.replace(
    "Authentication-Results: mx.google.com;\n       dkim=pass",
    "Authentication-Results: mx.google.com;\n       dkim=fail",
  ).replace(
    "Return-Path:",
    "Authentication-Results: mx.google.com; dkim=pass header.i=@notify.wellsfargo.com; dmarc=pass header.from=wellsfargo.com\nReturn-Path:",
  );
  assert.equal(parseAlert(parseEmail(forged)).status, "rejected");
});

test("a verdict from a server other than Gmail is not trusted", () => {
  const other = WF.replace("Authentication-Results: mx.google.com;", "Authentication-Results: mail.attacker.example;");
  assert.equal(readAuthResults(parseEmail(other).headers).trusted, false);
  assert.equal(parseAlert(parseEmail(other)).status, "rejected");
});

test("lookalike sender domain is not treated as the bank", () => {
  const lookalike = WF.replace("From: Wells Fargo <alerts@notify.wellsfargo.com>", "From: Wells Fargo <alerts@wellsfargo.com.attacker.example>");
  assert.deepEqual(parseAlert(parseEmail(lookalike)), { status: "skipped", reason: "unsupported_sender" });
});

test("DKIM from another domain does not authenticate the bank", () => {
  const other = WF.replace("dkim=pass header.i=@notify.wellsfargo.com", "dkim=pass header.i=@attacker.example");
  assert.equal(parseAlert(parseEmail(other)).status, "rejected");
});

// ── Non-purchase alerts ────────────────────────────────────────────────────

test("authentic non-purchase alert is skipped", () => {
  const statement = WF.replace("You made a purchase of=C2=A0$1,362.34", "Your statement is ready");
  assert.deepEqual(parseAlert(parseEmail(statement)), {
    status: "skipped",
    reason: "unrecognized_alert",
    issuer: "wellsfargo",
  });
});

// ── Values ─────────────────────────────────────────────────────────────────

test("amounts parse to integer cents", () => {
  assert.equal(parseAmountCents("$8.24"), 824);
  assert.equal(parseAmountCents("$1,234,567.89"), 123456789);
  assert.equal(parseAmountCents("12"), 1200);
  assert.equal(parseAmountCents("0.10"), 10);
  assert.equal(parseAmountCents("$0.00"), null);
  assert.equal(parseAmountCents("1,23.00"), null);
  assert.equal(parseAmountCents("abc"), null);
});

test("dates parse to local YYYY-MM-DD", () => {
  assert.equal(parseUsDate("1/5/2027"), "2027-01-05");
  assert.equal(parseUsDate("2/30/2026"), null);
  assert.equal(parseMonthNameDate("Sept. 3, 2026"), "2026-09-03");
  assert.equal(parseMonthNameDate("May 1, 2026"), "2026-05-01");
  assert.equal(parseMonthNameDate("December 31, 2026"), "2026-12-31");
  assert.equal(parseMonthNameDate("Foo 1, 2026"), null);
});

test("merchant names normalize for display and matching", () => {
  assert.deepEqual(normalizeMerchant("SQ *BLUE BOTTLE COFFEE"), { name: "Blue Bottle Coffee", key: "blue bottle coffee" });
  assert.deepEqual(normalizeMerchant("TARGET 00012345"), { name: "Target", key: "target" });
  assert.deepEqual(normalizeMerchant("Uber Eats"), { name: "Uber Eats", key: "uber eats" });
  assert.equal(normalizeMerchant("AMAZON.COM*AB12CD").key, "amazon com ab cd");
});
