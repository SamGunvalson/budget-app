-- =============================================================================
-- Email alert ingest: card-alert emails → transactions awaiting review, and
-- utility bill emails → the amount and date of a recurring transaction.
--
-- The ingest service (server/ingest) parses bank alert emails and calls the
-- functions in the `ingest` schema as the `email_ingest` role. That role has
-- no table privileges: it can only call four SECURITY DEFINER entry points.
-- The three that write act solely for users who opted in via email_ingest_settings. The
-- `ingest` schema is not exposed by PostgREST and API roles have no USAGE on it.
--
-- Requires: core base (transactions.needs_review / source_ref), updated-at
-- triggers (set_updated_at), category archiving (categories.is_archived).
-- Safe to re-run; transactional. Run as the database owner.
-- `email_ingest` is created NOLOGIN; enabling login is a deployment step.
-- =============================================================================
BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- 1. Tables
-- ─────────────────────────────────────────────────────────────────────────────

-- Per-user opt-in. No row (or enabled = false) means ingest refuses the user.
CREATE TABLE IF NOT EXISTS email_ingest_settings (
  user_id              UUID        PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  -- Off until switched on: saving another setting first must not opt the user in.
  enabled              BOOLEAN     NOT NULL DEFAULT FALSE,
  -- Category for merchants that match nothing; NULL → 'Uncategorized' (created on demand).
  fallback_category_id UUID        REFERENCES categories(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- For databases that ran an earlier version of this script.
ALTER TABLE email_ingest_settings ALTER COLUMN enabled SET DEFAULT FALSE;

-- Which account a card's alerts belong to, e.g. ('wellsfargo', '1234') → account.
CREATE TABLE IF NOT EXISTS alert_card_mappings (
  id          UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id     UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  issuer      TEXT        NOT NULL CHECK (issuer ~ '^[a-z0-9_]{1,32}$'),
  card_last4  TEXT        NOT NULL CHECK (card_last4 ~ '^[0-9]{4}$'),
  account_id  UUID        NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, issuer, card_last4)
);
CREATE INDEX IF NOT EXISTS idx_alert_card_mappings_account
  ON alert_card_mappings(account_id);

-- Which recurring transaction a biller account pays. The last 4 are of the account
-- digits as the email shows them (some are masked). `issuer` is the email's sender;
-- one sender can serve many billers (InvoiceCloud), so `biller` is part of the key.
CREATE TABLE IF NOT EXISTS bill_template_mappings (
  id                    UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id               UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  issuer                TEXT        NOT NULL CHECK (issuer ~ '^[a-z0-9_]{1,32}$'),
  account_last4         TEXT        NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  biller                TEXT        NOT NULL CHECK (char_length(biller) BETWEEN 1 AND 200),
  recurring_template_id UUID        NOT NULL UNIQUE REFERENCES recurring_templates(id) ON DELETE CASCADE,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- For databases that ran an earlier version of this script, which left out the biller.
ALTER TABLE bill_template_mappings
  DROP CONSTRAINT IF EXISTS bill_template_mappings_user_id_issuer_account_last4_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_bill_template_mappings_account
  ON bill_template_mappings(user_id, issuer, account_last4, lower(biller));

-- One row per processed email. Holds only the parsed alert fields, never the
-- email body. Rows waiting on a mapping keep enough data to import later.
CREATE TABLE IF NOT EXISTS email_ingest_log (
  id               UUID        PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id          UUID        NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  message_id       TEXT        NOT NULL CHECK (message_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  status           TEXT        NOT NULL CHECK (status IN (
                     'imported', 'unmapped_card', 'account_unavailable',
                     'unmapped_bill', 'no_recurring_match',
                     'rejected', 'skipped', 'failed')),
  -- For a bill, card_last4 holds the account's last 4, transaction_date the due
  -- date, merchant the biller, and amount is NULL when no payment is due.
  kind             TEXT        NOT NULL DEFAULT 'purchase' CHECK (kind IN ('purchase', 'bill')),
  reason           TEXT        CHECK (char_length(reason) <= 200),
  issuer           TEXT        CHECK (issuer ~ '^[a-z0-9_]{1,32}$'),
  card_last4       TEXT        CHECK (card_last4 ~ '^[0-9]{4}$'),
  amount           BIGINT      CHECK (amount > 0),
  transaction_date DATE,
  merchant         TEXT        CHECK (char_length(merchant) BETWEEN 1 AND 200),
  -- Category guesses from the ingest service, kept for retry_email_alerts().
  category_hints   TEXT[]      NOT NULL DEFAULT '{}' CHECK (cardinality(category_hints) <= 20),
  transaction_id   UUID        REFERENCES transactions(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, message_id)
);
-- For databases that ran an earlier version of this script.
ALTER TABLE email_ingest_log ADD COLUMN IF NOT EXISTS
  category_hints TEXT[] NOT NULL DEFAULT '{}' CHECK (cardinality(category_hints) <= 20);
ALTER TABLE email_ingest_log ADD COLUMN IF NOT EXISTS
  kind TEXT NOT NULL DEFAULT 'purchase' CHECK (kind IN ('purchase', 'bill'));
ALTER TABLE email_ingest_log DROP CONSTRAINT IF EXISTS email_ingest_log_status_check;
ALTER TABLE email_ingest_log ADD CONSTRAINT email_ingest_log_status_check CHECK (status IN (
  'imported', 'unmapped_card', 'account_unavailable', 'unmapped_bill', 'no_recurring_match',
  'rejected', 'skipped', 'failed'));
CREATE INDEX IF NOT EXISTS idx_email_ingest_log_user_created
  ON email_ingest_log(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_ingest_log_transaction
  ON email_ingest_log(transaction_id) WHERE transaction_id IS NOT NULL;

-- Explicit grants so upgrades do not depend on default privileges. RLS below
-- limits rows; the log is read/delete only for API users.
REVOKE ALL ON email_ingest_settings, alert_card_mappings, bill_template_mappings, email_ingest_log FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE, DELETE ON email_ingest_settings, alert_card_mappings, bill_template_mappings TO authenticated;
-- Upgraded databases grant new tables all four privileges by default (99_grants.sql).
REVOKE INSERT, UPDATE ON email_ingest_log FROM authenticated;
GRANT SELECT, DELETE ON email_ingest_log TO authenticated;

DROP TRIGGER IF EXISTS trg_email_ingest_settings_updated_at ON email_ingest_settings;
CREATE TRIGGER trg_email_ingest_settings_updated_at
  BEFORE INSERT OR UPDATE ON email_ingest_settings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_alert_card_mappings_updated_at ON alert_card_mappings;
CREATE TRIGGER trg_alert_card_mappings_updated_at
  BEFORE INSERT OR UPDATE ON alert_card_mappings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_bill_template_mappings_updated_at ON bill_template_mappings;
CREATE TRIGGER trg_bill_template_mappings_updated_at
  BEFORE INSERT OR UPDATE ON bill_template_mappings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_email_ingest_log_updated_at ON email_ingest_log;
CREATE TRIGGER trg_email_ingest_log_updated_at
  BEFORE INSERT OR UPDATE ON email_ingest_log
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Review flag rules on every transaction UPDATE, whatever the write path
-- (inline edits, bulk_update_transactions, the edit form, offline sync):
--   • source_ref never changes after insert;
--   • an update can clear needs_review but never set it (a stale offline copy
--     must not re-flag a reviewed row; only ingest INSERTs flag rows);
--   • editing a flagged row's details counts as reviewing it.
CREATE OR REPLACE FUNCTION public.transactions_review_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
BEGIN
  NEW.source_ref := OLD.source_ref;
  IF OLD.needs_review IS NOT TRUE THEN
    NEW.needs_review := FALSE;
  ELSIF NEW.needs_review AND (
       NEW.category_id      IS DISTINCT FROM OLD.category_id
    OR NEW.description      IS DISTINCT FROM OLD.description
    OR NEW.payee            IS DISTINCT FROM OLD.payee
    OR NEW.amount           IS DISTINCT FROM OLD.amount
    OR NEW.account_id       IS DISTINCT FROM OLD.account_id
    OR NEW.transaction_date IS DISTINCT FROM OLD.transaction_date
    OR NEW.is_income        IS DISTINCT FROM OLD.is_income
  ) THEN
    NEW.needs_review := FALSE;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_transactions_review_guard ON transactions;
CREATE TRIGGER trg_transactions_review_guard
  BEFORE UPDATE ON transactions
  FOR EACH ROW EXECUTE FUNCTION public.transactions_review_guard();

-- ─────────────────────────────────────────────────────────────────────────────
-- 2. RLS (mirrored in rls_complete.sql). The log has no INSERT/UPDATE policy:
--    only the SECURITY DEFINER functions below write it.
--    The fallback policies check ownership only. ingest.fallback_category()
--    ignores unsuitable types; checking the type here would block every later
--    settings change, even switching ingest off, once a category's type changed.
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE email_ingest_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own email ingest settings" ON email_ingest_settings;
CREATE POLICY "Users can view their own email ingest settings"
  ON email_ingest_settings FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own email ingest settings" ON email_ingest_settings;
CREATE POLICY "Users can insert their own email ingest settings"
  ON email_ingest_settings FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (fallback_category_id IS NULL OR EXISTS (
      SELECT 1 FROM categories c
      WHERE c.id = fallback_category_id AND c.user_id = auth.uid()))
  );

DROP POLICY IF EXISTS "Users can update their own email ingest settings" ON email_ingest_settings;
CREATE POLICY "Users can update their own email ingest settings"
  ON email_ingest_settings FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND (fallback_category_id IS NULL OR EXISTS (
      SELECT 1 FROM categories c
      WHERE c.id = fallback_category_id AND c.user_id = auth.uid()))
  );

DROP POLICY IF EXISTS "Users can delete their own email ingest settings" ON email_ingest_settings;
CREATE POLICY "Users can delete their own email ingest settings"
  ON email_ingest_settings FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

ALTER TABLE alert_card_mappings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own alert card mappings" ON alert_card_mappings;
CREATE POLICY "Users can view their own alert card mappings"
  ON alert_card_mappings FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own alert card mappings" ON alert_card_mappings;
CREATE POLICY "Users can insert their own alert card mappings"
  ON alert_card_mappings FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = account_id AND a.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Users can update their own alert card mappings" ON alert_card_mappings;
CREATE POLICY "Users can update their own alert card mappings"
  ON alert_card_mappings FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM accounts a WHERE a.id = account_id AND a.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Users can delete their own alert card mappings" ON alert_card_mappings;
CREATE POLICY "Users can delete their own alert card mappings"
  ON alert_card_mappings FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

ALTER TABLE bill_template_mappings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own bill template mappings" ON bill_template_mappings;
CREATE POLICY "Users can view their own bill template mappings"
  ON bill_template_mappings FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own bill template mappings" ON bill_template_mappings;
CREATE POLICY "Users can insert their own bill template mappings"
  ON bill_template_mappings FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM recurring_templates r WHERE r.id = recurring_template_id AND r.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Users can update their own bill template mappings" ON bill_template_mappings;
CREATE POLICY "Users can update their own bill template mappings"
  ON bill_template_mappings FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    AND EXISTS (SELECT 1 FROM recurring_templates r WHERE r.id = recurring_template_id AND r.user_id = auth.uid())
  );

DROP POLICY IF EXISTS "Users can delete their own bill template mappings" ON bill_template_mappings;
CREATE POLICY "Users can delete their own bill template mappings"
  ON bill_template_mappings FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

ALTER TABLE email_ingest_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can view their own email ingest log" ON email_ingest_log;
CREATE POLICY "Users can view their own email ingest log"
  ON email_ingest_log FOR SELECT TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own email ingest log" ON email_ingest_log;
CREATE POLICY "Users can delete their own email ingest log"
  ON email_ingest_log FOR DELETE TO authenticated
  USING (auth.uid() = user_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- 3. Ingest schema and role
-- ─────────────────────────────────────────────────────────────────────────────
CREATE SCHEMA IF NOT EXISTS ingest;
REVOKE ALL ON SCHEMA ingest FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'email_ingest') THEN
    CREATE ROLE email_ingest NOLOGIN;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA ingest TO email_ingest;

-- Grouping key for a merchant; matches normalizeMerchant().key in
-- server/ingest/src/values.js: lowercase, letters/digits only, digits dropped.
CREATE OR REPLACE FUNCTION ingest.merchant_key(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog
AS $$
  SELECT nullif(btrim(regexp_replace(regexp_replace(regexp_replace(
    lower(coalesce(p_text, '')), '[^a-z0-9 ]+', ' ', 'g'), '[0-9]+', ' ', 'g'), '\s+', ' ', 'g')), '');
$$;

-- The user's fallback category: the configured one if usable (active,
-- unarchived spending category), else an active 'Uncategorized' category
-- (restored from archive or created), saved as the fallback if none is set.
-- When that name belongs to an income/transfer category, 'Uncategorized
-- purchases' (then '... 2', '... 3') is used, so purchases stay spending.
CREATE OR REPLACE FUNCTION ingest.fallback_category(p_user_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_id uuid;
  v_name text := 'Uncategorized';
  v_try integer := 1;
BEGIN
  SELECT s.fallback_category_id INTO v_id
  FROM email_ingest_settings s
  JOIN categories c
    ON c.id = s.fallback_category_id AND c.user_id = s.user_id
   AND c.is_active AND NOT c.is_archived
   AND c.type IN ('needs', 'wants', 'savings')
  WHERE s.user_id = p_user_id;
  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT id INTO v_id
  FROM categories
  WHERE user_id = p_user_id AND is_active
    AND type IN ('needs', 'wants', 'savings')
    AND lower(name) ~ '^uncategorized( purchases( [0-9]+)?)?$'
  ORDER BY is_archived, created_at
  LIMIT 1;
  IF v_id IS NULL THEN
    -- Names are unique per user among active categories, whatever their type.
    WHILE EXISTS (
      SELECT 1 FROM categories
      WHERE user_id = p_user_id AND is_active AND lower(name) = lower(v_name)
    ) LOOP
      v_name := 'Uncategorized purchases' || CASE WHEN v_try > 1 THEN ' ' || v_try ELSE '' END;
      v_try := v_try + 1;
    END LOOP;
    INSERT INTO categories (user_id, name, type, color)
    VALUES (p_user_id, v_name, 'wants', '#78716C')
    RETURNING id INTO v_id;
  ELSE
    UPDATE categories SET is_archived = FALSE WHERE id = v_id AND is_archived;
  END IF;

  -- Remember it only when nothing is configured; a configured fallback that is
  -- archived or unsuitable is left for the user to change.
  UPDATE email_ingest_settings SET fallback_category_id = v_id
  WHERE user_id = p_user_id AND fallback_category_id IS NULL;
  RETURN v_id;
END;
$$;

-- Category for a purchase at p_merchant:
--   1. the category of the user's latest reviewed purchase at the same merchant
--      (posted and not future-dated, so recurring projections don't count);
--   2. the first hint naming one of the user's spending categories;
--   3. the fallback category.
CREATE OR REPLACE FUNCTION ingest.resolve_category(
  p_user_id uuid, p_merchant text, p_hints text[]
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_key text := ingest.merchant_key(p_merchant);
  v_fallback uuid;
  v_id uuid;
  v_hint text;
BEGIN
  SELECT fallback_category_id INTO v_fallback
  FROM email_ingest_settings WHERE user_id = p_user_id;

  IF v_key IS NOT NULL THEN
    SELECT t.category_id INTO v_id
    FROM transactions t
    JOIN categories c ON c.id = t.category_id
    WHERE t.user_id = p_user_id
      AND t.deleted_at IS NULL
      AND NOT t.needs_review
      AND t.is_income IS NOT TRUE
      AND t.transfer_group_id IS NULL
      AND t.status = 'posted'
      AND t.transaction_date BETWEEN CURRENT_DATE - 730 AND CURRENT_DATE
      AND c.is_active AND NOT c.is_archived
      AND c.type IN ('needs', 'wants', 'savings')
      AND c.id IS DISTINCT FROM v_fallback
      AND lower(c.name) !~ '^uncategorized( purchases( [0-9]+)?)?$'
      AND (ingest.merchant_key(t.payee) = v_key OR ingest.merchant_key(t.description) = v_key)
    ORDER BY t.transaction_date DESC, t.created_at DESC
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
  END IF;

  FOREACH v_hint IN ARRAY coalesce(p_hints, '{}'::text[]) LOOP
    SELECT id INTO v_id
    FROM categories
    WHERE user_id = p_user_id
      AND is_active AND NOT is_archived
      AND type IN ('needs', 'wants', 'savings')
      AND lower(name) = lower(btrim(v_hint))
    ORDER BY sort_order, created_at
    LIMIT 1;
    IF v_id IS NOT NULL THEN
      RETURN v_id;
    END IF;
  END LOOP;

  RETURN ingest.fallback_category(p_user_id);
END;
$$;

-- A purchase that a recurring template already put in the register. Returns the
-- transaction to link the alert to, or NULL to import it as a new one. It must
-- be the only live, unclaimed recurring expense on the same account with the
-- same amount within 3 days of the alert. When several fit, it is the only one of
-- them whose payee or description is named in the alert's merchant. An unposted match (and any companion
-- leg) takes the alert's date and is posted. A split one stays pending, because
-- the app records the split expense when it confirms the row.
DROP FUNCTION IF EXISTS ingest.match_recurring(uuid, uuid, bigint, date);
CREATE OR REPLACE FUNCTION ingest.match_recurring(
  p_user_id uuid, p_account_id uuid, p_amount bigint, p_transaction_date date, p_merchant text
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ids uuid[];
  v_named uuid[];
  -- Padded with spaces so that only whole words match.
  v_merchant text := ' ' || ingest.merchant_key(p_merchant) || ' ';
  v_group uuid;
  v_split boolean;
BEGIN
  -- The rows are locked so that the user cannot delete or edit the match before
  -- the alert is linked to it.
  SELECT array_agg(m.id), array_agg(m.id) FILTER (WHERE m.named) INTO v_ids, v_named
  FROM (SELECT t.id,
    -- Keys under 3 letters are too short to identify a merchant.
    EXISTS (
      SELECT 1 FROM unnest(ARRAY[ingest.merchant_key(t.payee), ingest.merchant_key(t.description)]) k
      WHERE length(k) >= 3 AND strpos(v_merchant, ' ' || k || ' ') > 0
    ) AS named
  FROM transactions t
  JOIN recurring_templates r ON r.id = t.recurring_template_id AND r.user_id = t.user_id
  JOIN categories c ON c.id = t.category_id
  WHERE t.user_id = p_user_id
    AND t.account_id = p_account_id
    AND t.amount = p_amount
    AND t.is_income IS NOT TRUE
    AND t.deleted_at IS NULL
    AND t.source_ref IS NULL
    AND t.status IN ('projected', 'pending', 'posted')
    AND t.transaction_date BETWEEN p_transaction_date - 3 AND p_transaction_date + 3
    AND r.is_transfer IS NOT TRUE
    AND c.type <> 'transfer'
    -- One alert per row: a second equal charge is a purchase of its own. A bill
    -- does not claim its row: the card charge that pays it still links to it.
    AND NOT EXISTS (
      SELECT 1 FROM email_ingest_log l
      WHERE l.user_id = p_user_id AND l.transaction_id = t.id AND l.kind = 'purchase')
  FOR UPDATE OF t) m;
  IF cardinality(v_ids) > 1 THEN
    v_ids := v_named;
  END IF;
  IF cardinality(v_ids) IS DISTINCT FROM 1 THEN
    RETURN NULL;
  END IF;

  SELECT t.transfer_group_id, coalesce(r.is_split, FALSE) INTO v_group, v_split
  FROM transactions t
  JOIN recurring_templates r ON r.id = t.recurring_template_id
  WHERE t.id = v_ids[1];

  -- recurring_occurrence_date keeps the schedule from generating the row again.
  UPDATE transactions SET
    status = CASE WHEN v_split THEN 'pending' ELSE 'posted' END,
    recurring_occurrence_date = coalesce(recurring_occurrence_date, transaction_date),
    transaction_date = p_transaction_date
  WHERE user_id = p_user_id
    AND deleted_at IS NULL
    AND status IN ('projected', 'pending')
    AND (id = v_ids[1] OR transfer_group_id = v_group);
  RETURN v_ids[1];
END;
$$;

-- Create the reviewable transaction for one parsed alert. Callers hold the
-- per-user advisory lock and record the outcome in email_ingest_log.
CREATE OR REPLACE FUNCTION ingest.import_alert(
  p_user_id uuid, p_message_id text, p_issuer text, p_card_last4 text,
  p_amount bigint, p_transaction_date date, p_merchant text, p_category_hints text[],
  OUT out_status text, OUT out_reason text, OUT out_transaction_id uuid
)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_account accounts%ROWTYPE;
  v_category uuid;
  v_source_ref text := 'email:' || p_message_id;
BEGIN
  SELECT a.* INTO v_account
  FROM alert_card_mappings m
  JOIN accounts a ON a.id = m.account_id AND a.user_id = m.user_id
  WHERE m.user_id = p_user_id AND m.issuer = p_issuer AND m.card_last4 = p_card_last4;
  IF NOT FOUND THEN
    out_status := 'unmapped_card';
    RETURN;
  END IF;
  IF v_account.is_active IS NOT TRUE OR v_account.closed_at IS NOT NULL THEN
    out_status := 'account_unavailable';
    out_reason := 'The mapped account is closed or inactive.';
    RETURN;
  END IF;

  -- A message that already made its own transaction is handled by the insert below.
  IF NOT EXISTS (
    SELECT 1 FROM transactions WHERE user_id = p_user_id AND source_ref = v_source_ref
  ) THEN
    out_transaction_id := ingest.match_recurring(
      p_user_id, v_account.id, p_amount, p_transaction_date, p_merchant);
    IF out_transaction_id IS NOT NULL THEN
      out_status := 'imported';
      out_reason := 'Matched a recurring transaction.';
      RETURN;
    END IF;
  END IF;

  v_category := ingest.resolve_category(p_user_id, p_merchant, p_category_hints);

  INSERT INTO transactions (
    user_id, account_id, category_id, amount, description, payee,
    transaction_date, is_income, status, needs_review, source_ref
  ) VALUES (
    p_user_id, v_account.id, v_category, p_amount, p_merchant, p_merchant,
    p_transaction_date, FALSE, 'posted', TRUE, v_source_ref
  )
  ON CONFLICT (user_id, source_ref) WHERE source_ref IS NOT NULL DO NOTHING
  RETURNING id INTO out_transaction_id;

  IF out_transaction_id IS NULL THEN
    -- Already imported. A deleted row stays deleted and is not reported as imported.
    SELECT id INTO out_transaction_id
    FROM transactions
    WHERE user_id = p_user_id AND source_ref = v_source_ref AND deleted_at IS NULL;
    IF out_transaction_id IS NULL THEN
      out_status := 'skipped';
      out_reason := 'The transaction from this email was deleted.';
      RETURN;
    END IF;
  END IF;
  out_status := 'imported';
END;
$$;

-- Apply one bill to its recurring transaction: the occurrence scheduled nearest
-- the due date, within 15 days. Only an unposted row changes: it takes the
-- bill's amount and due date and is confirmed as usual. When nothing is due
-- (p_amount = 0) the occurrence is removed as if the user had deleted it.
-- Callers hold the per-user advisory lock and record the outcome.
DROP FUNCTION IF EXISTS ingest.import_bill(uuid, text, text, bigint, date);
CREATE OR REPLACE FUNCTION ingest.import_bill(
  p_user_id uuid, p_issuer text, p_account_last4 text, p_biller text, p_amount bigint, p_due_date date,
  OUT out_status text, OUT out_reason text, OUT out_transaction_id uuid
)
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_template uuid;
  v_row transactions%ROWTYPE;
BEGIN
  IF p_due_date < CURRENT_DATE THEN
    out_status := 'skipped';
    out_reason := 'The bill was already past its due date.';
    RETURN;
  END IF;

  SELECT recurring_template_id INTO v_template
  FROM bill_template_mappings
  WHERE user_id = p_user_id AND issuer = p_issuer AND account_last4 = p_account_last4
    AND lower(biller) = lower(p_biller);
  IF NOT FOUND THEN
    out_status := 'unmapped_bill';
    RETURN;
  END IF;

  -- Posted and user-deleted occurrences are considered too, so that a bill for
  -- one of them is not applied to the next month's row instead. The lock waits for
  -- a confirmation in progress and then reads the row as confirmed, so the status
  -- checks below hold until this transaction ends.
  SELECT t.* INTO v_row
  FROM transactions t
  JOIN recurring_templates r ON r.id = t.recurring_template_id AND r.user_id = t.user_id
  WHERE t.user_id = p_user_id
    AND t.recurring_template_id = v_template
    AND (t.deleted_at IS NULL OR t.occurrence_skipped)
    AND t.is_income IS NOT TRUE
    AND t.transfer_group_id IS NULL
    AND r.is_transfer IS NOT TRUE
    AND abs(coalesce(t.recurring_occurrence_date, t.transaction_date) - p_due_date) <= 15
  ORDER BY abs(coalesce(t.recurring_occurrence_date, t.transaction_date) - p_due_date),
           (t.deleted_at IS NULL) DESC, t.created_at DESC
  LIMIT 1
  FOR UPDATE OF t;
  IF NOT FOUND THEN
    out_status := 'no_recurring_match';
    out_reason := 'No upcoming recurring transaction within 15 days of the due date.';
    RETURN;
  END IF;
  IF v_row.deleted_at IS NOT NULL THEN
    out_status := 'skipped';
    out_reason := 'The recurring transaction for this bill was deleted.';
    RETURN;
  END IF;
  IF v_row.status = 'posted' THEN
    out_status := 'skipped';
    out_reason := 'The recurring transaction was already posted, so it was not changed.';
    RETURN;
  END IF;

  out_transaction_id := v_row.id;
  out_status := 'imported';
  IF p_amount = 0 THEN
    UPDATE transactions SET deleted_at = NOW(), occurrence_skipped = TRUE WHERE id = v_row.id;
    out_reason := 'No payment due; the recurring transaction was removed.';
    RETURN;
  END IF;
  -- recurring_occurrence_date keeps the schedule from generating the row again.
  UPDATE transactions SET
    amount = p_amount,
    recurring_occurrence_date = coalesce(recurring_occurrence_date, transaction_date),
    transaction_date = p_due_date
  WHERE id = v_row.id;
  out_reason := 'Updated a recurring transaction.';
END;
$$;

CREATE OR REPLACE FUNCTION ingest.assert_enabled(p_user_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  IF p_user_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM email_ingest_settings WHERE user_id = p_user_id AND enabled
  ) THEN
    RAISE EXCEPTION 'Email ingest is not enabled for this user.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
END;
$$;

-- Entry point: one parsed purchase alert. Returns
-- { status, duplicate, transaction_id }. A message already recorded is not
-- processed again unless it was previously skipped or failed.
CREATE OR REPLACE FUNCTION ingest.ingest_card_alert(
  p_user_id uuid,
  p_message_id text,
  p_issuer text,
  p_card_last4 text,
  p_amount bigint,
  p_transaction_date date,
  p_merchant text,
  p_category_hints text[] DEFAULT '{}'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_merchant text := left(btrim(coalesce(p_merchant, '')), 200);
  v_existing email_ingest_log%ROWTYPE;
  v_result record;
BEGIN
  PERFORM ingest.assert_enabled(p_user_id);
  IF p_message_id IS NULL OR p_message_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_issuer IS NULL OR p_issuer !~ '^[a-z0-9_]{1,32}$'
     OR p_card_last4 IS NULL OR p_card_last4 !~ '^[0-9]{4}$'
     OR p_amount IS NULL OR p_amount <= 0 OR p_amount > 10000000000
     OR p_transaction_date IS NULL
     OR p_transaction_date NOT BETWEEN CURRENT_DATE - 366 AND CURRENT_DATE + 7
     OR v_merchant = ''
     OR coalesce(cardinality(p_category_hints), 0) > 20 THEN
    RAISE EXCEPTION 'Invalid card alert.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 17493));

  SELECT * INTO v_existing
  FROM email_ingest_log
  WHERE user_id = p_user_id AND message_id = p_message_id
  FOR UPDATE;
  IF FOUND AND v_existing.status NOT IN ('skipped', 'failed') THEN
    RETURN jsonb_build_object(
      'status', v_existing.status, 'duplicate', TRUE,
      'transaction_id', v_existing.transaction_id);
  END IF;

  SELECT * INTO v_result FROM ingest.import_alert(
    p_user_id, p_message_id, p_issuer, p_card_last4, p_amount,
    p_transaction_date, v_merchant, p_category_hints);

  INSERT INTO email_ingest_log (
    user_id, message_id, status, reason, issuer, card_last4,
    amount, transaction_date, merchant, category_hints, transaction_id
  ) VALUES (
    p_user_id, p_message_id, v_result.out_status, v_result.out_reason, p_issuer, p_card_last4,
    p_amount, p_transaction_date, v_merchant, coalesce(p_category_hints, '{}'), v_result.out_transaction_id
  )
  ON CONFLICT (user_id, message_id) DO UPDATE SET
    status = EXCLUDED.status,
    reason = EXCLUDED.reason,
    issuer = EXCLUDED.issuer,
    card_last4 = EXCLUDED.card_last4,
    amount = EXCLUDED.amount,
    transaction_date = EXCLUDED.transaction_date,
    merchant = EXCLUDED.merchant,
    category_hints = EXCLUDED.category_hints,
    transaction_id = EXCLUDED.transaction_id;

  RETURN jsonb_build_object(
    'status', v_result.out_status, 'duplicate', FALSE,
    'transaction_id', v_result.out_transaction_id);
END;
$$;

-- Entry point: one parsed bill; p_amount is 0 when no payment is due. Returns
-- and repeats exactly like ingest_card_alert.
CREATE OR REPLACE FUNCTION ingest.ingest_bill(
  p_user_id uuid,
  p_message_id text,
  p_issuer text,
  p_account_last4 text,
  p_amount bigint,
  p_due_date date,
  p_biller text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_biller text := left(btrim(coalesce(p_biller, '')), 200);
  v_existing email_ingest_log%ROWTYPE;
  v_result record;
BEGIN
  PERFORM ingest.assert_enabled(p_user_id);
  IF p_message_id IS NULL OR p_message_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_issuer IS NULL OR p_issuer !~ '^[a-z0-9_]{1,32}$'
     OR p_account_last4 IS NULL OR p_account_last4 !~ '^[0-9]{4}$'
     OR p_amount IS NULL OR p_amount < 0 OR p_amount > 10000000000
     OR p_due_date IS NULL
     OR p_due_date NOT BETWEEN CURRENT_DATE - 366 AND CURRENT_DATE + 120
     OR v_biller = '' THEN
    RAISE EXCEPTION 'Invalid bill.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 17493));

  SELECT * INTO v_existing
  FROM email_ingest_log
  WHERE user_id = p_user_id AND message_id = p_message_id
  FOR UPDATE;
  IF FOUND AND v_existing.status NOT IN ('skipped', 'failed') THEN
    RETURN jsonb_build_object(
      'status', v_existing.status, 'duplicate', TRUE,
      'transaction_id', v_existing.transaction_id);
  END IF;

  SELECT * INTO v_result FROM ingest.import_bill(
    p_user_id, p_issuer, p_account_last4, v_biller, p_amount, p_due_date);

  INSERT INTO email_ingest_log (
    user_id, message_id, kind, status, reason, issuer, card_last4,
    amount, transaction_date, merchant, transaction_id
  ) VALUES (
    p_user_id, p_message_id, 'bill', v_result.out_status, v_result.out_reason, p_issuer, p_account_last4,
    nullif(p_amount, 0), p_due_date, v_biller, v_result.out_transaction_id
  )
  ON CONFLICT (user_id, message_id) DO UPDATE SET
    kind = EXCLUDED.kind,
    status = EXCLUDED.status,
    reason = EXCLUDED.reason,
    issuer = EXCLUDED.issuer,
    card_last4 = EXCLUDED.card_last4,
    amount = EXCLUDED.amount,
    transaction_date = EXCLUDED.transaction_date,
    merchant = EXCLUDED.merchant,
    transaction_id = EXCLUDED.transaction_id;

  RETURN jsonb_build_object(
    'status', v_result.out_status, 'duplicate', FALSE,
    'transaction_id', v_result.out_transaction_id);
END;
$$;

-- Entry point: an email that produced no alert (failed authentication,
-- unsupported or unrecognized, or a parse error). Keeps the first outcome.
CREATE OR REPLACE FUNCTION ingest.record_email_event(
  p_user_id uuid,
  p_message_id text,
  p_status text,
  p_reason text DEFAULT NULL,
  p_issuer text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  PERFORM ingest.assert_enabled(p_user_id);
  IF p_message_id IS NULL OR p_message_id !~ '^[A-Za-z0-9_-]{1,128}$'
     OR p_status IS NULL OR p_status NOT IN ('rejected', 'skipped', 'failed')
     OR (p_issuer IS NOT NULL AND p_issuer !~ '^[a-z0-9_]{1,32}$') THEN
    RAISE EXCEPTION 'Invalid email event.' USING ERRCODE = 'invalid_parameter_value';
  END IF;

  INSERT INTO email_ingest_log (user_id, message_id, status, reason, issuer)
  VALUES (p_user_id, p_message_id, p_status, left(p_reason, 200), p_issuer)
  ON CONFLICT (user_id, message_id) DO NOTHING;
END;
$$;

-- Entry point: read-only setup check for the service's `check` command.
-- 'enabled', 'disabled', or 'not_set_up' (no settings row, or a wrong user id).
CREATE OR REPLACE FUNCTION ingest.user_status(p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(
    (SELECT CASE WHEN enabled THEN 'enabled' ELSE 'disabled' END
     FROM email_ingest_settings WHERE user_id = p_user_id),
    'not_set_up');
$$;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ingest FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ingest.ingest_card_alert(uuid, text, text, text, bigint, date, text, text[]) TO email_ingest;
GRANT EXECUTE ON FUNCTION ingest.ingest_bill(uuid, text, text, text, bigint, date, text) TO email_ingest;
GRANT EXECUTE ON FUNCTION ingest.record_email_event(uuid, text, text, text, text) TO email_ingest;
GRANT EXECUTE ON FUNCTION ingest.user_status(uuid) TO email_ingest;

-- ─────────────────────────────────────────────────────────────────────────────
-- 4. retry_email_alerts() — user-facing: import the caller's alerts that were
--    waiting for a card mapping, an open account, a bill link or an upcoming
--    recurring transaction. Bills whose row was cleared because its template was
--    edited are applied again to the regenerated row. Returns the number imported.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.retry_email_alerts()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_user uuid := auth.uid();
  v_row email_ingest_log%ROWTYPE;
  v_result record;
  v_count integer := 0;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = 'insufficient_privilege';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_user::text, 17493));

  FOR v_row IN
    SELECT * FROM email_ingest_log
    WHERE user_id = v_user
      AND (status IN ('unmapped_card', 'account_unavailable', 'unmapped_bill', 'no_recurring_match')
        OR (kind = 'bill' AND status = 'imported' AND transaction_date >= CURRENT_DATE
          AND EXISTS (SELECT 1 FROM transactions t
            WHERE t.id = transaction_id AND t.deleted_at IS NOT NULL AND NOT t.occurrence_skipped)))
    ORDER BY created_at
    FOR UPDATE
  LOOP
    IF v_row.kind = 'bill' THEN
      SELECT * INTO v_result FROM ingest.import_bill(
        v_row.user_id, v_row.issuer, v_row.card_last4, v_row.merchant, coalesce(v_row.amount, 0), v_row.transaction_date);
    ELSE
      SELECT * INTO v_result FROM ingest.import_alert(
        v_row.user_id, v_row.message_id, v_row.issuer, v_row.card_last4, v_row.amount,
        v_row.transaction_date, v_row.merchant, v_row.category_hints);
    END IF;
    UPDATE email_ingest_log
    SET status = v_result.out_status,
        reason = v_result.out_reason,
        transaction_id = v_result.out_transaction_id
    WHERE id = v_row.id;
    IF v_result.out_status = 'imported' THEN
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.retry_email_alerts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.retry_email_alerts() TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
