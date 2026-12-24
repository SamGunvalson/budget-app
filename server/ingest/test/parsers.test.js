// Card-alert parsing. Fixtures are synthetic: they mirror the structure of
// real alerts but contain no real addresses, card numbers, locations,
// merchants, amounts or dates.
// Keep it that way — this repository is public.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { parseEmail, decodeEncodedWords } from "../src/mime.js";
import { addressDomain, readAuthResults } from "../src/authenticity.js";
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
      amountCents: 123456,
      transactionDate: "2026-01-15",
      merchant: "Example Hardware",
      merchantKey: "example hardware",
      rawMerchant: "EXAMPLE HARDWARE #1234 in SPRINGFIELD, IL, USA",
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
      amountCents: 4567,
      transactionDate: "2026-02-10",
      merchant: "Example Cafe",
      merchantKey: "example cafe",
      rawMerchant: "Example Cafe",
    },
  });
});

test("Capital One alert parses from HTML when there is no plain-text part", () => {
  const email = { ...parseEmail(C1), text: null };
  const result = parseAlert(email);
  assert.equal(result.status, "parsed");
  assert.equal(result.alert.amountCents, 4567);
  assert.equal(result.alert.cardLast4, "5678");
});

test("CRLF line endings parse the same", () => {
  const crlf = parseAlert(parseEmail(WF.replace(/\n/g, "\r\n")));
  assert.equal(crlf.status, "parsed");
  assert.equal(crlf.alert.amountCents, 123456);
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

test("a bank address in the display name does not count as the sender", () => {
  assert.equal(addressDomain('"<alerts@wellsfargo.com>" <x@attacker.example>'), "attacker.example");
  assert.equal(addressDomain('"a \\" <b@wellsfargo.com>" <x@attacker.example>'), "attacker.example");
  assert.equal(addressDomain("(<alerts@wellsfargo.com>) x@attacker.example"), "attacker.example");
  for (const from of ["<a@wellsfargo.com> <x@attacker.example>", "a@wellsfargo.com, x@attacker.example", '"open <a@wellsfargo.com>', ""]) {
    assert.equal(addressDomain(from), null, from);
  }
  assert.equal(addressDomain("Wells Fargo <alerts@notify.wellsfargo.com>"), "notify.wellsfargo.com");
  assert.equal(addressDomain("alerts@notify.wellsfargo.com"), "notify.wellsfargo.com");

  // An encoded display name must not be decoded into an address either.
  const encoded = `=?UTF-8?B?${Buffer.from("<alerts@wellsfargo.com>").toString("base64")}?=`;
  const spoofed = WF.replace("From: Wells Fargo <alerts@notify.wellsfargo.com>", `From: ${encoded} <x@attacker.example>`);
  assert.equal(parseAlert(parseEmail(spoofed)).reason, "unsupported_sender");
  const twoSenders = WF.replace("From: Wells Fargo", "From: x@attacker.example\nFrom: Wells Fargo");
  assert.equal(parseAlert(parseEmail(twoSenders)).reason, "unsupported_sender");
});

test("only the domain part of a DKIM identity counts", () => {
  const verdict = (dkim) => readAuthResults([{ name: "authentication-results", value: `mx.google.com; ${dkim}` }]).dkimPassDomains;
  assert.deepEqual(verdict("dkim=pass header.i=wellsfargo.com@attacker.example header.s=x"), ["attacker.example"]);
  assert.deepEqual(verdict("dkim=pass header.i=alerts@notify.wellsfargo.com"), ["notify.wellsfargo.com"]);
  assert.deepEqual(verdict("dkim=pass header.d=wellsfargo.com"), ["wellsfargo.com"]);
});

test("clauses smuggled in through the envelope address are not trusted", () => {
  const smuggled = 'spf=pass smtp.mailfrom="a; dkim=pass header.i=@wellsfargo.com; dmarc=pass header.from=wellsfargo.com; b"@attacker.example';
  for (const real of ["", "; dmarc=pass header.from=attacker.example"]) {
    const headers = [
      { name: "authentication-results", value: `mx.google.com; ${smuggled}${real}` },
      { name: "from", value: "<alerts@wellsfargo.com>" },
    ];
    assert.equal(readAuthResults(headers).trusted, false);
  }
  const twice = "mx.google.com; dmarc=pass header.from=wellsfargo.com; dmarc=fail header.from=wellsfargo.com";
  assert.equal(readAuthResults([{ name: "authentication-results", value: twice }]).trusted, false);
});

// ── Non-purchase alerts ────────────────────────────────────────────────────

test("authentic non-purchase alert is skipped", () => {
  const statement = WF.replace("You made a purchase of=C2=A0$1,234.56", "Your statement is ready");
  assert.deepEqual(parseAlert(parseEmail(statement)), {
    status: "skipped",
    reason: "unrecognized_alert",
    issuer: "wellsfargo",
  });
});

// ── Values ─────────────────────────────────────────────────────────────────

test("amounts parse to integer cents", () => {
  assert.equal(parseAmountCents("$45.67"), 4567);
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

// ── Bills ─────────────────────────────────────────────────────────────────

const XCEL = fixture("xcelenergy-bill.eml");
const CPE = fixture("centerpoint-bill.eml");
const IC = fixture("invoicecloud-bill.eml");
const billOf = (eml) => parseAlert(parseEmail(eml));

test("utility bills parse", () => {
  assert.deepEqual(billOf(XCEL), { status: "parsed", alert: {
    issuer: "xcelenergy", kind: "bill", accountLast4: "4321", amountCents: 4567, dueDate: "2026-01-28", biller: "Xcel Energy" } });
  assert.deepEqual(billOf(CPE), { status: "parsed", alert: {
    issuer: "centerpoint", kind: "bill", accountLast4: "7654", amountCents: 102345, dueDate: "2026-02-03", biller: "CenterPoint Energy" } });
  assert.deepEqual(billOf(IC), { status: "parsed", alert: {
    issuer: "invoicecloud", kind: "bill", accountLast4: "5678", amountCents: 6789, dueDate: "2026-01-21", biller: "City of Example, MN" } });
});

test("a credit balance means nothing is due; an unreadable amount is not a bill", () => {
  for (const credit of ["&ndash;$45.67", "\u2013$45.67", "-$45.67", "($45.67)", "$45.67CR", "$0.00"]) {
    assert.equal(billOf(XCEL.replaceAll("$45.67", credit)).alert?.amountCents, 0, credit);
  }
  for (const bad of ["pending", "$45.6", "-", ""]) {
    assert.equal(billOf(XCEL.replaceAll("$45.67", bad)).reason, "unrecognized_alert", bad);
  }
});

test("InvoiceCloud reminders and payment confirmations are not bills", () => {
  assert.equal(billOf(IC.replace("You have a new invoice from City of Example, MN!", "Thank you for your payment.")).reason, "unrecognized_alert");
});

test("spoofed bills are rejected, also through a quoted envelope address", () => {
  assert.equal(billOf(IC.replace("dkim=pass", "dkim=fail")).status, "rejected");
  // An attacker's quoted envelope address must not be able to add clauses.
  const injected = IC.replace("dkim=pass header.i=@invoicecloud.net", "dkim=pass header.i=@attacker.example")
    .replace(/smtp\.mailfrom="[^"]*"/, 'smtp.mailfrom="x; dkim=pass header.i=@invoicecloud.net "@attacker.example');
  assert.equal(billOf(injected).status, "rejected");
  const escaped = IC.replace(/smtp\.mailfrom="[^"]*"/, 'smtp.mailfrom="smtp.mailfrom=\\"a\\"; dkim=pass"@attacker.example');
  assert.equal(billOf(escaped).status, "rejected");
});
