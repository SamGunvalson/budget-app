import { db, getCurrentUser } from "./backend";

/**
 * Email alert ingest settings, card mappings, bill links and the ingest log.
 *
 * These tables are not mirrored in Dexie: reads and writes are online-only,
 * and callers invalidate the ["email_ingest", ...] queries after a write.
 * The ingest service itself writes transactions and the log through private
 * database functions (see sql_scripts/email_ingest.sql).
 */

/** Issuers the ingest service can parse, in display order. */
export const ALERT_ISSUERS = [
  { value: "wellsfargo", label: "Wells Fargo" },
  { value: "capitalone", label: "Capital One / Discover" },
];

/** Billers the ingest service can parse. InvoiceCloud bills name their own biller. */
const BILL_ISSUERS = [
  { value: "xcelenergy", label: "Xcel Energy" },
  { value: "centerpoint", label: "CenterPoint Energy" },
  { value: "invoicecloud", label: "InvoiceCloud" },
];

export function issuerLabel(issuer) {
  return [...ALERT_ISSUERS, ...BILL_ISSUERS].find((i) => i.value === issuer)?.label ?? issuer ?? "Unknown";
}

/** Log statuses whose alert can be imported later by retryEmailAlerts(). */
export const RETRYABLE_STATUSES = ["unmapped_card", "account_unavailable", "no_recurring_match"];

/**
 * True when the server has not been upgraded with the email ingest tables
 * (PostgREST: table missing from the schema cache).
 */
export function isEmailIngestUnavailable(error) {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

/** @returns {Promise<Object|null>} the caller's settings row, or null when never enabled */
export async function getEmailIngestSettings() {
  const { data, error } = await db
    .from("email_ingest_settings")
    .select("*")
    .maybeSingle();
  if (error) throw error;
  return data;
}

/**
 * Create or update the caller's settings.
 * @param {{ enabled?: boolean, fallback_category_id?: string|null }} changes
 */
export async function saveEmailIngestSettings(changes) {
  const user = await getCurrentUser();
  const row = { user_id: user.id };
  if (changes.enabled !== undefined) row.enabled = !!changes.enabled;
  if (changes.fallback_category_id !== undefined) {
    row.fallback_category_id = changes.fallback_category_id || null;
  }
  const { data, error } = await db
    .from("email_ingest_settings")
    .upsert(row, { onConflict: "user_id" })
    .select("*")
    .single();
  if (error) throw error;
  return data;
}

/** @returns {Promise<Array>} card → account mappings, issuer then last 4 */
export async function getAlertCardMappings() {
  const { data, error } = await db
    .from("alert_card_mappings")
    .select("*")
    .order("issuer")
    .order("card_last4");
  if (error) throw error;
  return data || [];
}

/**
 * @param {{ issuer: string, card_last4: string, account_id: string }} mapping
 */
export async function createAlertCardMapping({ issuer, card_last4, account_id }) {
  const user = await getCurrentUser();
  const { data, error } = await db
    .from("alert_card_mappings")
    .insert({ user_id: user.id, issuer, card_last4, account_id })
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") {
      throw new Error("That card is already mapped. Remove the existing mapping first.");
    }
    throw error;
  }
  return data;
}

export async function deleteAlertCardMapping(id) {
  const { error } = await db.from("alert_card_mappings").delete().eq("id", id);
  if (error) throw error;
}

/**
 * Most recent ingest outcomes, newest first, plus the number of alerts
 * waiting on a card mapping, an open account or a recurring transaction.
 * Bills not linked yet are listed by getUnlinkedBills() instead.
 */
export async function getEmailIngestActivity({ limit = 15 } = {}) {
  const [recent, waiting] = await Promise.all([
    db
      .from("email_ingest_log")
      .select("id, kind, status, reason, issuer, card_last4, amount, transaction_date, merchant, transaction_id, created_at")
      .order("created_at", { ascending: false })
      .limit(limit),
    db
      .from("email_ingest_log")
      .select("id", { count: "exact", head: true })
      .in("status", RETRYABLE_STATUSES),
  ]);
  if (recent.error) throw recent.error;
  if (waiting.error) throw waiting.error;
  return { recent: recent.data || [], waitingCount: waiting.count || 0 };
}

/**
 * Recurring transactions a bill can update: plain expenses, including items of
 * a group. Transfers and linked-account pairs are left out.
 * @param {Array<Object>} templates nested templates from getRecurringTemplates
 */
export function billableTemplates(templates) {
  return (templates || [])
    .flatMap((t) => (t.is_group_parent ? t.children || [] : [t]))
    .filter((t) => t.is_active !== false && !t.is_transfer && !t.is_income && !t.to_account_id)
    .sort((a, b) => a.description.localeCompare(b.description));
}

/** @returns {Promise<Array>} biller account → recurring transaction links */
export async function getBillLinks() {
  const { data, error } = await db
    .from("bill_template_mappings")
    .select("*")
    .order("biller")
    .order("account_last4");
  if (error) throw error;
  return data || [];
}

/**
 * Biller accounts that sent a bill but are not linked, each with its latest bill.
 * InvoiceCloud serves many billers, so an account is told apart by biller too.
 * @returns {Promise<Array<{ issuer: string, account_last4: string, biller: string, amount: number|null, due_date: string }>>}
 */
export async function getUnlinkedBills() {
  const { data, error } = await db
    .from("email_ingest_log")
    .select("issuer, card_last4, merchant, amount, transaction_date")
    .eq("status", "unmapped_bill")
    .order("transaction_date", { ascending: false });
  if (error) throw error;
  const latest = new Map();
  for (const row of data || []) {
    const key = `${row.issuer}|${row.card_last4}|${row.merchant}`;
    if (!latest.has(key)) {
      latest.set(key, {
        issuer: row.issuer,
        account_last4: row.card_last4,
        biller: row.merchant,
        amount: row.amount,
        due_date: row.transaction_date,
      });
    }
  }
  return [...latest.values()];
}

/**
 * Link a biller account to a recurring transaction, then apply its waiting bills.
 * @returns {Promise<number>} how many waiting alerts were applied
 */
export async function linkBill({ issuer, account_last4, biller }, recurringTemplateId) {
  const user = await getCurrentUser();
  const { error } = await db
    .from("bill_template_mappings")
    .insert({ user_id: user.id, issuer, account_last4, biller, recurring_template_id: recurringTemplateId });
  if (error) {
    if (error.code === "23505") {
      throw new Error("That bill or recurring transaction is already linked. Remove the existing link first.");
    }
    throw error;
  }
  return retryEmailAlerts();
}

export async function deleteBillLink(id) {
  const { error } = await db.from("bill_template_mappings").delete().eq("id", id);
  if (error) throw error;
}

/** Forget the waiting bills of an account the user does not want to link. */
export async function dismissUnlinkedBill({ issuer, account_last4, biller }) {
  const { error } = await db
    .from("email_ingest_log")
    .delete()
    .eq("status", "unmapped_bill")
    .eq("issuer", issuer)
    .eq("card_last4", account_last4)
    .eq("merchant", biller);
  if (error) throw error;
}

/**
 * Import alerts that arrived before their card was mapped (or while the
 * account was closed), and apply waiting bills. @returns {Promise<number>} how many were imported
 */
export async function retryEmailAlerts() {
  const { data, error } = await db.rpc("retry_email_alerts");
  if (error) throw error;
  return Number(data) || 0;
}
