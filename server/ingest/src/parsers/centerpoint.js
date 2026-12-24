// CenterPoint Energy "Your bill is ready" email (HTML only), sent through a
// mailing vendor's domain (tmr3.com):
//
//   Account number: 1234567890-1
//   Amount due: $45.67
//   Due date: 01/15/2026

import { billAlert } from "../values.js";

export const issuer = "centerpoint";
export const orgDomains = ["centerpointenergy.com", "tmr3.com"];

export function parse(text) {
  if (!/CenterPoint Energy bill is ready/i.test(text)) return null;
  return billAlert({
    biller: "CenterPoint Energy",
    account: /Account number:\s*([\d-]+)/i.exec(text)?.[1],
    dueDate: /Due date:\s*(\S+)/i.exec(text)?.[1],
    amount: /Amount due:\s*(\S+)/i.exec(text)?.[1],
  });
}
