// Database calls, made as the `email_ingest` role. That role can execute only
// these two functions; it has no table access.

export function createDb(pool, userId) {
  return {
    async ingestAlert(a) {
      const { rows } = await pool.query(
        "SELECT ingest.ingest_card_alert($1, $2, $3, $4, $5, $6, $7, $8) AS result",
        [userId, a.messageId, a.issuer, a.cardLast4, a.amountCents, a.transactionDate, a.merchant, a.hints],
      );
      return rows[0]?.result ?? null;
    },
    async recordEvent({ messageId, status, reason = null, issuer = null }) {
      await pool.query(
        "SELECT ingest.record_email_event($1, $2, $3, $4, $5)",
        [userId, messageId, status, reason, issuer],
      );
    },
  };
}
