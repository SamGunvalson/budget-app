import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const sqlDirectory = resolve(fileURLToPath(new URL('../sql_scripts/', import.meta.url)));
const setupScripts = [
  'schema_create.sql',
  'split_expenses.sql',
  'add_updated_at.sql',
  'category_archiving.sql',
  'phase3_aggregations.sql',
  'phase4_mutations.sql',
  'email_ingest.sql',
  'rls_complete.sql',
];
const migrationScripts = [
  'account_statement_cycle.sql',
  'accounts_closed.sql',
  'asymmetric_transfer.sql',
  'card_statement_payments.sql',
  'custom_interval.sql',
  'email_alert_ingest.sql',
  'partnership_hardening_rls.sql',
  'partnership_seen.sql',
  'recurring_group_new_children.sql',
  'recurring_occurrence_date.sql',
  'recurring_projection_cleanup.sql',
  'recurring_skipped_occurrences.sql',
  'report_as_of.sql',
  'split_dedup.sql',
  'split_fix_rls.sql',
  'split_recurring.sql',
  'split_soft_delete_rpc.sql',
  'sync_integrity.sql',
  'transactions_soft_delete_rls.sql',
];
const readSqlFile = (file) => readFileSync(join(sqlDirectory, file), 'utf8');
const applyOrder = readSqlFile('local/apply_order.txt').split('\n')
  .filter((line) => line && !line.startsWith('#'));

test('fresh setup contains all current scripts and no historical repairs', () => {
  assert.deepEqual(readdirSync(sqlDirectory).filter((file) => file.endsWith('.sql')).sort(),
    [...setupScripts].sort());
  assert.deepEqual(readdirSync(join(sqlDirectory, 'migrations'))
    .filter((file) => file.endsWith('.sql')).sort(), migrationScripts);
  assert.deepEqual(applyOrder, [
    'local/00_roles.sql',
    'local/01_auth_schema.sql',
    ...setupScripts,
    'local/99_grants.sql',
  ]);
  for (const file of applyOrder) {
    assert.ok(existsSync(join(sqlDirectory, file)), `Missing setup file: ${file}`);
  }
  const documentedOrder = [...readSqlFile('README.md')
    .matchAll(/^\d+\. \[[^\]]+\]\(\.\/([^)]*\.sql)\)/gm)].map((match) => match[1]);
  assert.deepEqual(documentedOrder, setupScripts);
});

test('base occurrence lookup index matches the retained upgrade definition', () => {
  const index = /CREATE INDEX(?: IF NOT EXISTS)? idx_transactions_recurring_occurrence\s+ON transactions\([^;]+;/;
  const base = readSqlFile('schema_create.sql').match(index)?.[0];
  const migration = readSqlFile('migrations/recurring_occurrence_date.sql').match(index)?.[0];
  assert.ok(base);
  assert.ok(migration);
  const normalize = (sql) => sql.replace(' IF NOT EXISTS', '').replace(/\s+/g, ' ');
  assert.equal(normalize(base), normalize(migration));
});

test('report as-of upgrade matches the fresh report RPC definitions', () => {
  const setup = readSqlFile('phase3_aggregations.sql');
  const migration = readSqlFile('migrations/report_as_of.sql');
  for (const name of [
    'get_plan_vs_actual',
    'get_plan_vs_actual_ytd',
    'get_monthly_spending_trend',
    'get_yearly_spending_trend',
  ]) {
    const rpc = new RegExp(`DROP FUNCTION IF EXISTS ${name}\\([^)]*\\);\\s+CREATE OR REPLACE FUNCTION ${name}\\([\\s\\S]*?\\n\\$\\$;`);
    const base = setup.match(rpc)?.[0];
    assert.ok(base, `Missing ${name} in fresh setup`);
    assert.equal(migration.match(rpc)?.[0], base, `${name} upgrade differs from fresh setup`);
    assert.match(base, /p_as_of\s+date\s+DEFAULT NULL/);
    assert.match(base, /AND \(p_as_of IS NULL OR \(t\.status = 'posted' AND t\.transaction_date <= p_as_of\)\)/);
  }
});

test('statement cycle upgrade matches the fresh account schema and balances RPC', () => {
  const setup = readSqlFile('phase3_aggregations.sql');
  const migration = readSqlFile('migrations/account_statement_cycle.sql');
  const rpc = /DROP FUNCTION IF EXISTS get_account_balances\([^)]*\);\s+CREATE OR REPLACE FUNCTION get_account_balances\([\s\S]*?\n\$\$;/;
  const base = setup.match(rpc)?.[0];
  assert.ok(base, 'Missing get_account_balances in fresh setup');
  assert.equal(migration.match(rpc)?.[0], base, 'get_account_balances upgrade differs from fresh setup');
  const schema = readSqlFile('schema_create.sql');
  for (const column of ['statement_close_day', 'payment_due_day', 'payment_account_id']) {
    assert.match(schema, new RegExp(`\\n\\s+${column}\\s`), `Base schema missing ${column}`);
    assert.match(migration, new RegExp(`ADD COLUMN IF NOT EXISTS ${column}\\s`), `Upgrade missing ${column}`);
    assert.match(base, new RegExp(`a\\.${column},`), `get_account_balances does not return ${column}`);
  }
  assert.match(schema, /CONSTRAINT accounts_payment_account_not_self/);
  assert.match(migration, /ADD CONSTRAINT accounts_payment_account_not_self/);
});

test('legacy repair include resolves and database image bundles historical migrations', () => {
  const include = readSqlFile('local/98_local_fixes.sql').match(/^\\ir (.+)$/m)?.[1];
  assert.ok(include);
  assert.equal(resolve(sqlDirectory, 'local', include),
    join(sqlDirectory, 'migrations/transactions_soft_delete_rls.sql'));
  assert.ok(existsSync(resolve(sqlDirectory, 'local', include)));
  const dockerfile = readSqlFile('Dockerfile');
  assert.match(dockerfile, /^COPY \*\.sql \/sql_scripts\/$/m);
  assert.match(dockerfile, /^COPY migrations\/ \/sql_scripts\/migrations\/$/m);
  assert.match(dockerfile, /^COPY local\/ \/sql_scripts\/local\/$/m);
});

test('fresh base supplies the latest soft-delete RPC and grants', () => {
  const rpc = /CREATE OR REPLACE FUNCTION public\.soft_delete_transaction\(txn_id uuid\)[\s\S]*?GRANT EXECUTE ON FUNCTION public\.soft_delete_transaction\(uuid\) TO authenticated;/;
  const base = readSqlFile('schema_create.sql').match(rpc)?.[0];
  // The legacy repair still installs the RPC; the skipped-occurrence upgrade
  // replaces it with the current definition.
  assert.ok(readSqlFile('migrations/transactions_soft_delete_rls.sql').match(rpc)?.[0]);
  const migration = readSqlFile('migrations/recurring_skipped_occurrences.sql').match(rpc)?.[0];
  assert.ok(base);
  assert.equal(base, migration);
  assert.match(base, /occurrence_skipped = \(recurring_template_id IS NOT NULL\)/);
});

test('skipped recurring occurrence upgrade matches fresh column and RPC', () => {
  const migration = readSqlFile('migrations/recurring_skipped_occurrences.sql');
  assert.match(migration, /^BEGIN;$/m);
  assert.match(migration, /^NOTIFY pgrst, 'reload schema';\nCOMMIT;$/m);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS occurrence_skipped BOOLEAN NOT NULL DEFAULT FALSE;/);
  assert.match(readSqlFile('schema_create.sql'), /\n\s+occurrence_skipped\s+BOOLEAN\s+NOT NULL DEFAULT FALSE,/);
  const rpc = /CREATE OR REPLACE FUNCTION public\.get_skipped_recurring_occurrences\(p_from date\)[\s\S]*?GRANT EXECUTE ON FUNCTION public\.get_skipped_recurring_occurrences\(date\) TO authenticated;/;
  const setup = readSqlFile('phase4_mutations.sql').match(rpc)?.[0];
  assert.ok(setup);
  assert.equal(migration.match(rpc)?.[0], setup);
  assert.match(setup, /SECURITY DEFINER\s+SET search_path = public/);
  assert.match(setup, /WHERE user_id = auth\.uid\(\)\s+AND deleted_at IS NOT NULL\s+AND occurrence_skipped/);
  assert.match(setup, /REVOKE EXECUTE[\s\S]*FROM PUBLIC, anon;/);
});

test('email ingest upgrade matches fresh columns/indexes and includes the current setup', () => {
  const schema = readSqlFile('schema_create.sql');
  const migration = readSqlFile('migrations/email_alert_ingest.sql');
  assert.match(schema, /\n\s+needs_review\s+BOOLEAN\s+NOT NULL DEFAULT FALSE,/);
  assert.match(schema, /\n\s+source_ref\s+TEXT\s+CHECK \(char_length\(source_ref\) BETWEEN 1 AND 200\),/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS needs_review BOOLEAN NOT NULL DEFAULT FALSE,/);
  assert.match(migration, /ADD COLUMN IF NOT EXISTS source_ref TEXT CHECK \(char_length\(source_ref\) BETWEEN 1 AND 200\);/);
  for (const name of ['idx_transactions_source_ref', 'idx_transactions_needs_review']) {
    const index = new RegExp(`CREATE (?:UNIQUE )?INDEX(?: IF NOT EXISTS)? ${name}\\s+ON transactions\\([^;]+;`);
    const normalize = (sql) => sql.replace(' IF NOT EXISTS', '').replace(/\s+/g, ' ');
    const base = schema.match(index)?.[0];
    assert.ok(base, `Base schema missing ${name}`);
    assert.equal(normalize(migration.match(index)?.[0] ?? ''), normalize(base), `${name} upgrade differs`);
  }
  // The unique source index must cover deleted rows so a deleted import is not re-created.
  assert.match(schema, /idx_transactions_source_ref\s+ON transactions\(user_id, source_ref\) WHERE source_ref IS NOT NULL;/);
  const include = migration.match(/^\\ir (.+)$/m)?.[1];
  assert.equal(resolve(sqlDirectory, 'migrations', include), join(sqlDirectory, 'email_ingest.sql'));
});

test('email ingest policies are mirrored in complete RLS and the ingest API stays private', () => {
  const setup = readSqlFile('email_ingest.sql');
  const policies = setup.slice(
    setup.indexOf('ALTER TABLE email_ingest_settings ENABLE ROW LEVEL SECURITY;'),
    setup.indexOf('-- 3. Ingest schema'),
  ).replace(/\n-- ─+\n?$/, '').trim();
  assert.ok(policies.includes('CREATE POLICY'));
  assert.ok(readSqlFile('rls_complete.sql').includes(policies), 'rls_complete.sql email ingest policies differ');
  assert.doesNotMatch(policies, /IF NOT EXISTS/);
  assert.doesNotMatch(policies, /ON email_ingest_log FOR (INSERT|UPDATE)/);

  assert.match(setup, /REVOKE ALL ON SCHEMA ingest FROM PUBLIC;/);
  assert.match(setup, /CREATE ROLE email_ingest NOLOGIN;/);
  assert.match(setup, /REVOKE ALL ON ALL FUNCTIONS IN SCHEMA ingest FROM PUBLIC;/);
  const grants = [...setup.matchAll(/GRANT [^;]*? TO (\w+);/g)];
  for (const [statement, role] of grants) {
    if (/ingest\./.test(statement) || /SCHEMA ingest/.test(statement)) {
      assert.equal(role, 'email_ingest', `ingest object granted to ${role}`);
    }
  }
  assert.deepEqual(
    grants.filter(([, role]) => role === 'email_ingest').map(([statement]) => statement.replace(/\s+/g, ' ')),
    [
      'GRANT USAGE ON SCHEMA ingest TO email_ingest;',
      'GRANT EXECUTE ON FUNCTION ingest.ingest_card_alert(uuid, text, text, text, bigint, date, text, text[]) TO email_ingest;',
      'GRANT EXECUTE ON FUNCTION ingest.ingest_bill(uuid, text, text, text, bigint, date, text) TO email_ingest;',
      'GRANT EXECUTE ON FUNCTION ingest.record_email_event(uuid, text, text, text, text) TO email_ingest;',
      'GRANT EXECUTE ON FUNCTION ingest.user_status(uuid) TO email_ingest;',
    ],
  );
  // Only the entry points run as definer; helpers rely on their caller.
  const definers = [...setup.matchAll(/CREATE OR REPLACE FUNCTION ([\w.]+)\([\s\S]*?\nAS \$\$/g)]
    .filter(([body]) => /SECURITY DEFINER/.test(body)).map(([, name]) => name);
  assert.deepEqual(definers, ['ingest.ingest_card_alert', 'ingest.ingest_bill', 'ingest.record_email_event', 'ingest.user_status', 'public.retry_email_alerts']);
  assert.match(setup, /retry_email_alerts[\s\S]*?v_user uuid := auth\.uid\(\);[\s\S]*?WHERE user_id = v_user/);
  assert.match(setup, /REVOKE EXECUTE ON FUNCTION public\.retry_email_alerts\(\) FROM PUBLIC, anon;/);
  assert.match(setup, /GRANT SELECT, DELETE ON email_ingest_log TO authenticated;/);
  // Upgraded databases default-grant writes on new tables; the log revokes them.
  assert.match(setup, /REVOKE INSERT, UPDATE ON email_ingest_log FROM authenticated;/);
  // Saving another setting first must not switch ingest on, in old copies either.
  assert.match(setup, /enabled\s+BOOLEAN\s+NOT NULL DEFAULT FALSE/);
  assert.match(setup, /ALTER TABLE email_ingest_settings ALTER COLUMN enabled SET DEFAULT FALSE;/);
  // A type check in the policy would block switching ingest off after the fallback's type changed.
  assert.doesNotMatch(policies, /c\.type/);
  // Unmatched purchases must never land in an income or transfer category.
  assert.match(setup, /AND type IN \('needs', 'wants', 'savings'\)\s+AND lower\(name\) ~ '\^uncategorized/);
  // Alerts imported after a retry keep the category guesses they arrived with.
  assert.match(setup, /ADD COLUMN IF NOT EXISTS\s+category_hints/);
  assert.match(setup, /v_row\.merchant, v_row\.category_hints\);/);
  // Edits clear the review flag on every write path; updates can never set it.
  assert.match(setup, /CREATE TRIGGER trg_transactions_review_guard\s+BEFORE UPDATE ON transactions/);
  assert.match(setup, /NEW\.source_ref := OLD\.source_ref;\s+IF OLD\.needs_review IS NOT TRUE THEN\s+NEW\.needs_review := FALSE;/);
  // Fresh installs grant all public tables after setup; the log must stay read/delete.
  const grantsFile = readSqlFile('local/99_grants.sql');
  const blanket = grantsFile.indexOf('GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;');
  const revoke = grantsFile.indexOf('REVOKE INSERT, UPDATE ON email_ingest_log FROM authenticated;');
  assert.ok(blanket >= 0 && revoke > blanket, '99_grants must revoke log writes after the blanket grant');
});

test('ingest category history ignores pending, projected and future transactions', () => {
  const setup = readSqlFile('email_ingest.sql');
  const start = setup.indexOf('FUNCTION ingest.resolve_category(');
  const body = setup.slice(start, setup.indexOf('$$;', start));
  assert.match(body, /AND t\.status = 'posted'/);
  assert.match(body, /t\.transaction_date BETWEEN CURRENT_DATE - 730 AND CURRENT_DATE\n/);
});

test('enabling the ingest login refuses an empty password', () => {
  const login = readSqlFile('local/email_ingest_login.sql');
  const guard = login.search(/\\if :email_ingest_password_empty\s+DO \$\$ BEGIN RAISE EXCEPTION/);
  assert.ok(guard >= 0 && guard < login.indexOf('ALTER ROLE'));
  assert.ok(login.indexOf('\\set ON_ERROR_STOP 1') < guard);
});

test('fresh split setup and upgrade supply the same split soft-delete RPC', () => {
  const rpc = /CREATE OR REPLACE FUNCTION public\.soft_delete_split_expense\([\s\S]*?GRANT EXECUTE ON FUNCTION public\.soft_delete_split_expense\(uuid, uuid\) TO authenticated;/;
  const setup = readSqlFile('split_expenses.sql').match(rpc)?.[0];
  const migration = readSqlFile('migrations/split_soft_delete_rpc.sql').match(rpc)?.[0];
  assert.ok(setup);
  assert.equal(setup, migration);
  assert.match(setup, /SECURITY DEFINER\s+SET search_path = public/);
  assert.match(setup, /AND s\.deleted_at IS NULL/);
  assert.match(setup, /auth\.uid\(\) IN \(p\.user_a_id, p\.user_b_id\)/);
  assert.match(setup, /REVOKE EXECUTE[\s\S]*FROM PUBLIC, anon;/);
});

test('fresh setup and recurring cleanup upgrade supply the same restricted RPC', () => {
  const rpc = /CREATE OR REPLACE FUNCTION public\.soft_delete_recurring_projections\([\s\S]*?GRANT EXECUTE ON FUNCTION public\.soft_delete_recurring_projections\(uuid\[\], uuid\[\], date\) TO authenticated;/;
  const setup = readSqlFile('phase4_mutations.sql').match(rpc)?.[0];
  const migration = readSqlFile('migrations/recurring_projection_cleanup.sql').match(rpc)?.[0];
  assert.ok(setup);
  assert.equal(setup, migration);
  assert.match(setup, /SECURITY DEFINER\s+SET search_path = public/);
  assert.match(setup, /WHERE user_id = v_user_id\s+AND deleted_at IS NULL\s+AND recurring_template_id IS NOT NULL\s+AND status IN \('projected', 'pending'\)\s+AND transaction_date >= p_from_date/);
  assert.match(setup, /GET DIAGNOSTICS v_count = ROW_COUNT/);
  assert.match(setup, /REVOKE EXECUTE[\s\S]*FROM PUBLIC, anon;/);
});

test('sync integrity upgrade matches the fresh RPCs and timestamp triggers', () => {
  const migration = readSqlFile('migrations/sync_integrity.sql');
  const setup = readSqlFile('phase4_mutations.sql');
  for (const [name, args] of [['update_transfer_legs', 'jsonb'], ['get_deleted_transaction_ids', 'timestamptz']]) {
    const rpc = new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\([\\s\\S]*?GRANT EXECUTE ON FUNCTION public\\.${name}\\(${args}\\) TO authenticated;`);
    const base = setup.match(rpc)?.[0];
    assert.ok(base, `Missing ${name} in fresh setup`);
    assert.equal(migration.match(rpc)?.[0], base, `${name} upgrade differs from fresh setup`);
    assert.match(base, /REVOKE EXECUTE[\s\S]*FROM PUBLIC, anon;/);
  }
  assert.match(setup, /get_deleted_transaction_ids[\s\S]*?SECURITY DEFINER\s+SET search_path = public[\s\S]*?WHERE user_id = auth\.uid\(\)/);
  const triggers = /DROP TRIGGER IF EXISTS trg_transactions_updated_at[\s\S]*?ON transactions\(user_id, updated_at, id\);/;
  const baseTriggers = readSqlFile('add_updated_at.sql').match(triggers)?.[0];
  assert.ok(baseTriggers);
  assert.equal(migration.match(triggers)?.[0], baseTriggers);
  for (const table of ['transactions', 'categories', 'accounts', 'budget_plans', 'budget_items', 'user_preferences', 'recurring_templates']) {
    assert.match(baseTriggers, new RegExp(`BEFORE INSERT OR UPDATE ON ${table}\\n`), `${table} is not server-stamped`);
  }
});

function runInitializer(failAt, extraEnv = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'budget-sql-layout-'));
  const executable = join(directory, 'psql');
  const log = join(directory, 'calls.jsonl');
  writeFileSync(executable, `#!${process.execPath}
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.SQL_TEST_LOG, JSON.stringify(args) + '\\n');
if (args.includes(process.env.SQL_TEST_FAIL_AT)) process.exit(7);
`, { mode: 0o755 });
  try {
    const result = spawnSync('sh', [join(sqlDirectory, 'local/init.sh')], {
      cwd: directory,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${directory}${delimiter}${process.env.PATH}`,
        SQL_DIR: sqlDirectory,
        POSTGRES_USER: 'fixture-owner',
        POSTGRES_DB: 'fixture-db',
        AUTHENTICATOR_PASSWORD: 'fixture-authenticator',
        AUTH_ADMIN_PASSWORD: 'fixture-auth-admin',
        SQL_TEST_LOG: log,
        SQL_TEST_FAIL_AT: failAt ? join(sqlDirectory, failAt) : '',
        EMAIL_INGEST_PASSWORD: '',
        ...extraEnv,
      },
    });
    assert.ifError(result.error);
    const calls = existsSync(log)
      ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
      : [];
    return { ...result, calls };
  } finally {
    if (existsSync(log)) unlinkSync(log);
    unlinkSync(executable);
    rmdirSync(directory);
  }
}

test('initializer invokes psql in dependency order from an unrelated working directory', () => {
  const result = runInitializer();
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls.map((args) => args[args.indexOf('--file') + 1]),
    applyOrder.map((file) => join(sqlDirectory, file)));
  for (const args of result.calls) {
    assert.ok(args.includes('ON_ERROR_STOP=1'));
    assert.ok(args.includes('fixture-owner'));
    assert.ok(args.includes('fixture-db'));
    assert.ok(args.includes('authenticator_password=fixture-authenticator'));
    assert.ok(args.includes('auth_admin_password=fixture-auth-admin'));
  }
});

test('initializer enables email ingest login only when its password is set', () => {
  const result = runInitializer(undefined, { EMAIL_INGEST_PASSWORD: 'fixture-ingest' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.calls.length, applyOrder.length + 1);
  const last = result.calls.at(-1);
  assert.equal(last.at(-1), join(sqlDirectory, 'local/email_ingest_login.sql'));
  assert.ok(last.includes('email_ingest_password=fixture-ingest'));
  assert.ok(last.includes('ON_ERROR_STOP=1'));
  assert.match(readSqlFile('local/email_ingest_login.sql'), /ALTER ROLE email_ingest LOGIN PASSWORD %L', :'email_ingest_password'\)\n\\gexec/);
});

test('initializer stops immediately when a setup script fails', () => {
  const failedScript = 'add_updated_at.sql';
  const result = runInitializer(failedScript);
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.calls.length, applyOrder.indexOf(failedScript) + 1);
  assert.equal(result.calls.at(-1).at(-1), join(sqlDirectory, failedScript));
});

test('fresh setup and group upgrade supply the same upsert_recurring_group RPC', () => {
  const rpc = /CREATE OR REPLACE FUNCTION upsert_recurring_group\([\s\S]*?\n\$\$;/;
  const setup = readSqlFile('phase4_mutations.sql').match(rpc)?.[0];
  const migration = readSqlFile('migrations/recurring_group_new_children.sql').match(rpc)?.[0];
  assert.ok(setup);
  assert.equal(setup, migration);
  // Inserted children must be recorded as kept, or the cleanup step
  // deactivates rows added while editing a group.
  assert.match(setup, /INSERT INTO recurring_templates[\s\S]*?RETURNING id INTO v_child_id;\s+END IF;[\s\S]*?v_kept_ids := array_append\(v_kept_ids, v_child_id\);\s+v_idx := v_idx \+ 1;/);
});
