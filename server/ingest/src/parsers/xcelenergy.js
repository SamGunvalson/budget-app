// Xcel Energy "Your Statement is Ready" bill. Account digits are masked:
//
//   Account #: XX-12345678-X
//   Due Date: 1/15/2026
//   Payment Amount:
//   $45.67            (a credit balance reads "–$45.67")

import { billAlert } from "../values.js";

export const issuer = "xcelenergy";
export const orgDomains = ["xcelenergy.com"];

export function parse(text) {
  if (!/BILL SUMMARY/i.test(text)) return null;
  return billAlert({
    biller: "Xcel Energy",
    account: /Account #:\s*([X\d-]+)/i.exec(text)?.[1],
    dueDate: /Due Date:\s*(\S+)/i.exec(text)?.[1],
    amount: /Payment Amount:\s*(\S+)/i.exec(text)?.[1],
  });
}
