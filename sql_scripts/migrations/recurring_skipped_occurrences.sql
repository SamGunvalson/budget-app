-- Run with psql as the database owner before deploying the updated frontend.
-- Transactional and safe to re-run.
--
-- Deleting a recurring occurrence soft-deletes it, and the generator only sees
-- live rows, so it recreated the occurrence on the next run. Projection
-- cleanup (template edits, orphans) also soft-deletes rows that must
-- regenerate, so only user deletes (soft_delete_transaction) mark the row
-- occurrence_skipped. Existing deleted rows cannot be told apart and are not
-- backfilled.
BEGIN;

ALTER TABLE public.transactions
  ADD COLUMN IF NOT EXISTS occurrence_skipped BOOLEAN NOT NULL DEFAULT FALSE;

-- Definer access avoids SELECT RLS rejecting the soft-deleted result.
-- Ownership and live-row checks must remain explicit because this bypasses RLS.
-- A user-deleted recurring occurrence is marked skipped so it is not regenerated.
CREATE OR REPLACE FUNCTION public.soft_delete_transaction(txn_id uuid)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.transactions
  SET deleted_at = now(), updated_at = now(),
      occurrence_skipped = (recurring_template_id IS NOT NULL)
  WHERE id = txn_id AND user_id = auth.uid() AND deleted_at IS NULL;
$$;
REVOKE EXECUTE ON FUNCTION public.soft_delete_transaction(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.soft_delete_transaction(uuid) TO authenticated;

-- get_skipped_recurring_occurrences(p_from date)
-- SELECT RLS hides deleted rows, so the generator reads the caller's own
-- user-deleted occurrences on or after p_from through this definer RPC, as a
-- JSON array of distinct {recurring_template_id, occurrence_date}.
CREATE OR REPLACE FUNCTION public.get_skipped_recurring_occurrences(p_from date)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'recurring_template_id', s.recurring_template_id,
      'occurrence_date', s.occurrence_date
    ) ORDER BY s.recurring_template_id, s.occurrence_date), '[]'::jsonb)
  FROM (
    SELECT DISTINCT recurring_template_id,
      COALESCE(recurring_occurrence_date, transaction_date) AS occurrence_date
    FROM public.transactions
    WHERE user_id = auth.uid()
      AND deleted_at IS NOT NULL
      AND occurrence_skipped
      AND recurring_template_id IS NOT NULL
      AND COALESCE(recurring_occurrence_date, transaction_date) >= p_from
  ) AS s;
$$;
REVOKE EXECUTE ON FUNCTION public.get_skipped_recurring_occurrences(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_skipped_recurring_occurrences(date) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
