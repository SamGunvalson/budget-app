-- Enable login for the email ingest role (created NOLOGIN by email_ingest.sql).
-- init.sh runs this on a fresh volume only when EMAIL_INGEST_PASSWORD is set.
-- On an existing database, after migrations/email_alert_ingest.sql:
--   psql -X -v ON_ERROR_STOP=1 -v email_ingest_password="$EMAIL_INGEST_PASSWORD" \
--     -U postgres -d postgres -f /sql_scripts/local/email_ingest_login.sql
-- Re-running rotates the password. An empty password is refused: Postgres would
-- accept it silently and every login would then fail.
\set ON_ERROR_STOP 1
SELECT btrim(:'email_ingest_password') = '' AS email_ingest_password_empty
\gset
\if :email_ingest_password_empty
DO $$ BEGIN RAISE EXCEPTION 'email_ingest_password is empty. Set and export EMAIL_INGEST_PASSWORD first.'; END $$;
\endif
SELECT format('ALTER ROLE email_ingest LOGIN PASSWORD %L', :'email_ingest_password')
\gexec
