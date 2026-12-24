// InvoiceCloud "You have a new invoice" email (HTML only). Many cities and
// utilities bill through it from one sender address, so the biller is named in
// the text and the account number tells bills apart. Reminders and payment
// confirmations are not bills and are skipped.
//
//   You have a new invoice from City of Example, MN!
//   Account Number: 012345
//   Invoice Due Date: 1/15/2026
//   Balance Due: $45.67

import { billAlert } from "../values.js";

export const issuer = "invoicecloud";
export const orgDomains = ["invoicecloud.net", "invoicecloud.com"];

export function parse(text) {
  const biller = /You have a new invoice from (.+?)!/i.exec(text)?.[1];
  if (!biller) return null;
  return billAlert({
    biller,
    account: /Account Number:\s*(\S+)/i.exec(text)?.[1],
    dueDate: /Invoice Due Date:\s*(\S+)/i.exec(text)?.[1],
    amount: /Balance Due:\s*(\S+)/i.exec(text)?.[1],
  });
}
