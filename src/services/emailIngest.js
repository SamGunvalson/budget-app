import { db, getCurrentUser } from "./backend";

/**
 * Email alert ingest settings, card mappings and the ingest log.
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

export function issuerLabel(issuer) {
  return ALERT_ISSUERS.find((i) => i.value === issuer)?.label ?? issuer ?? "Unknown";
}

/** Log statuses whose alert can be imported later by retryEmailAlerts(). */
export const RETRYABLE_STATUSES = ["unmapped_card", "account_unavailable"];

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
 * waiting on a card mapping or an open account.
 */
export async function getEmailIngestActivity({ limit = 15 } = {}) {
  const [recent, waiting] = await Promise.all([
    db
      .from("email_ingest_log")
      .select("id, status, reason, issuer, card_last4, amount, transaction_date, merchant, transaction_id, created_at")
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
 * Import alerts that arrived before their card was mapped (or while the
 * account was closed). @returns {Promise<number>} how many were imported
 */
export async function retryEmailAlerts() {
  const { data, error } = await db.rpc("retry_email_alerts");
  if (error) throw error;
  return Number(data) || 0;
}
