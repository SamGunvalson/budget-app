// Database calls, made as the `email_ingest` role. That role can execute only
// these functions; it has no table access.

// Without timeouts a half-open connection would leave a poll waiting forever.
export function poolOptions(connectionString, max) {
  return { connectionString, max, connectionTimeoutMillis: 10_000, query_timeout: 30_000, keepAlive: true };
}

export function createDb(pool, userId) {
  return {
    async ingestAlert(a) {
      const { rows } = await pool.query(
        "SELECT ingest.ingest_card_alert($1, $2, $3, $4, $5, $6, $7, $8) AS result",
        [userId, a.messageId, a.issuer, a.cardLast4, a.amountCents, a.transactionDate, a.merchant, a.hints],
      );
      return rows[0]?.result ?? null;
    },
    async ingestBill(b) {
      const { rows } = await pool.query(
        "SELECT ingest.ingest_bill($1, $2, $3, $4, $5, $6, $7) AS result",
        [userId, b.messageId, b.issuer, b.accountLast4, b.amountCents, b.dueDate, b.biller],
      );
      return rows[0]?.result ?? null;
    },
    async recordEvent({ messageId, status, reason = null, issuer = null }) {
      await pool.query(
        "SELECT ingest.record_email_event($1, $2, $3, $4, $5)",
        [userId, messageId, status, reason, issuer],
      );
    },
    /** @returns {Promise<"enabled"|"disabled"|"not_set_up">} */
    async userStatus() {
      const { rows } = await pool.query("SELECT ingest.user_status($1) AS status", [userId]);
      return rows[0]?.status ?? "not_set_up";
    },
  };
}
