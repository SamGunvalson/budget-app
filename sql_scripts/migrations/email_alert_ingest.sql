-- =============================================================================
-- Migration: Email alert ingest
--
-- Adds:
--   • transactions.needs_review — TRUE for automatically created rows until reviewed
--   • transactions.source_ref   — origin of an automatic row ('email:<message id>'),
--     unique per user including deleted rows, so each email imports once
-- then applies the current email ingest setup (../email_ingest.sql): settings,
-- card mappings, ingest log, their RLS, the `ingest` schema, the NOLOGIN
-- `email_ingest` role, and retry_email_alerts().
--
-- Safe to re-run. Run as the database owner with psql (the include below is a
-- psql meta-command), before deploying the updated frontend:
--   psql -X -v ON_ERROR_STOP=1 -f /sql_scripts/migrations/email_alert_ingest.sql
-- Current setup equivalent: core base + email_ingest.sql.
-- =============================================================================
BEGIN;

ALTER TABLE transactions
  ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS source_ref TEXT CHECK (char_length(source_ref) BETWEEN 1 AND 200);

-- Covers deleted rows on purpose: a deleted imported row still blocks re-import.
CREATE UNIQUE INDEX IF NOT EXISTS idx_transactions_source_ref
  ON transactions(user_id, source_ref) WHERE source_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_transactions_needs_review
  ON transactions(user_id, transaction_date DESC)
  WHERE needs_review AND deleted_at IS NULL;

COMMIT;

\ir ../email_ingest.sql
