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
  'rls_complete.sql',
];
const migrationScripts = [
  'account_statement_cycle.sql',
  'accounts_closed.sql',
  'asymmetric_transfer.sql',
  'card_statement_payments.sql',
  'custom_interval.sql',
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

function runInitializer(failAt) {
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
