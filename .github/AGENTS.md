# Copilot Instructions — Budget App

A personal budget tracking PWA built with React 19 + Vite, with a self-hosted backend (PostgreSQL 16 + RLS, PostgREST, and a Fastify auth service in Docker Compose), and full offline support via Dexie.js (IndexedDB).

## Commands

```bash
npm run dev       # Start dev server at http://localhost:5173
npm run build     # Production build
npm run lint      # ESLint
npm test          # Fast unit tests (no Docker or database needed)
npm run verify    # lint + unit tests + build
```

Use Node.js 22.12+ for frontend development. Auth-service and deployment tests
need isolated PostgreSQL/Docker resources; see
[validation](../docs/SETUP_GUIDE.md#validation).

## Architecture

### Data flow (reads)

New component reads go through React Query hooks in `src/hooks/queries.js`.
Mirrored-table hooks use corresponding `*Offline` functions from
`src/services/offlineAware.js`; SWR reads serve Dexie immediately and revalidate
in the background, awaiting the backend on a cold online cache.
Partnership/split hooks use their services directly because those tables are
not Dexie-mirrored. Provider/imperative preference reads use existing offline
wrappers. **Do not add direct backend reads to components**; preserve specialized
existing paths unless their migration is explicitly in scope.

Failed reads: `swrRead` (`src/services/cache.js`) returns the local cache when
the backend is unreachable (offline, 502–504, expired session). When the
backend rejects a request (another 4xx/5xx) and nothing is cached, it throws,
so the query errors. Pages check `isQueryUnavailable(query)` and show
`DataUnavailable`, never empty or zero figures. Connectivity classification
lives in `src/services/connectivity.js`.

### Data flow (writes)

Mutations may be called directly from components via the `*Offline` wrappers in `src/services/offlineAware.js` — no hook layer is required for writes. Each wrapper:

1. Online: calls the underlying service through the backend, then updates Dexie.
2. Offline: writes to Dexie with `_offline` flags and enqueues the mutation for sync.

Mirrored-table wrappers call `notifyTable(tableName)` internally to invalidate
matching queries through `src/services/queryBridge.js`. Non-mirrored
partnership/split mutations retain their explicit query invalidation paths;
do not assume the bridge subscribes to those tables.

### Offline sync

`src/services/sync.js` pushes queued mutations to the backend on reconnect using a last-write-wins strategy. The sync queue lives in `src/utils/syncQueue.js`.

### Cache invalidation

Query keys follow `[tableName, ...specifics]`. The bridge in
`src/services/queryBridge.js` subscribes to the seven mirrored tables and
broad-invalidates their queries when `notifyTable(tableName)` fires. It also
lists derived cross-table dependencies. Preserve those dependencies when adding
new reads; non-mirrored tables need their existing explicit invalidation.

### Auth & RLS

Auth state is managed by `src/contexts/AuthContext.jsx`. All client auth calls go through `src/services/auth/` (backed by the auth service in `server/auth/`); do not call auth endpoints directly from components. PostgreSQL Row-Level Security, with the auth compatibility shim in `sql_scripts/local/`, scopes database access to the authenticated user — no need to manually filter by `user_id` in reads (but `user_id` must be set on inserts). The PostgREST client (`db`) and server origin live in `src/services/backend.js`; services import `db` from there.

### Mobile layout

Below 1024px, or in the native app, the app uses the mobile shell: a bottom tab
bar plus floating page actions (`MobileChrome`). Pages register their actions
with `usePageActions` and hide the matching header buttons with
`mobile:hidden`. Use the `mobile:` / `desktop:` Tailwind variants rather than
`sm:`/`lg:` for shell differences. See STYLE_GUIDE → *Mobile layout*.

### Routing

All pages are lazy-loaded. Each protected route is wrapped in `<ProtectedPage>` with a per-page skeleton fallback. Routes are defined in `src/App.jsx`.

## Key Conventions

### Money is always cents

All monetary values are stored and passed around as **integer cents**. Use the helpers from `src/utils/helpers.js`:

- `toCents(dollars)` — convert user input to cents before saving
- `toDollars(cents)` — convert for math (pass `{ raw: true }` to bypass safe-mode masking)
- `formatCurrency(cents)` — format for display (applies safe-mode masking)

Never store or compute with floats. Never pass dollar amounts to the backend.

### Transaction classification

`is_income` alone does not determine whether something is income or a spending credit. Use the helpers:

- `isTrueIncome(tx)` — `is_income=true` AND category type is `'income'`
- `isSpendingCredit(tx)` — `is_income=true` in a spending category (reduces spend, not income)
- `isIncomeDebit(tx)` — `is_income=false` in an income category (reduces income total)

### Category types

Always one of: `'income'` | `'needs'` | `'wants'` | `'savings'` | `'transfer'`

### Dates

YYYY-MM-DD strings from the DB must be parsed as **local** dates, not UTC, to avoid off-by-one issues:

```js
new Date(dateStr + "T00:00:00"); // correct
new Date(dateStr); // wrong — parses as UTC midnight
```

### Soft deletes

The `transactions` and `split_expenses` tables use `deleted_at` (nullable timestamp) rather than hard deletes. Always filter `deleted_at IS NULL` in queries.

### Contexts

Each context is split into two files:

- `src/contexts/FooContext.jsx` — the provider component
- `src/contexts/fooContextValue.js` — the context object consumed by hooks

Contexts: `AuthContext`, `MonthYearContext`, `PageActionsContext`, `SafeModeContext`, `ThemeContext`.

### Safe mode

Safe mode masks financial values for screenshots/screensharing. It hooks into `formatCurrency`, `toDollars`, `formatAxisDollar`, and `maskAccountName` — all in `src/utils/helpers.js`. Any new display of amounts or account names **must** go through these helpers rather than formatting inline.

### Styling

- Dark mode is default. All components must support both light and dark variants.
- Palette **Forest & Gold** (tokens in `src/index.css`): `stone-*` is re-tinted to sage/forest neutrals and `amber-*` to gold. Keep using those scales, or the semantic tokens (`paper`, `panel`, `ink`, `soft`, `line`, `tint`, `forest`, `gold`, `income`, `warn`). **teal/emerald** income/success, **violet** analytics, **red** errors and over-budget, **orange** warnings (never amber). Expense amounts in transaction lists are ink, not red.
- Text on gold (`bg-amber-500`) is `text-stone-950`, never `text-white`. No gradient buttons.
- Page roots use `app-bg min-h-screen`. Page H1s use `font-display font-medium` (bundled Newsreader serif); do not use the serif for body text.
- Page titles go through `PageHeader` (eyebrow + serif title). Buttons use `Button` / `buttonClasses()`: at most one gold `primary` per screen; the selected segment in a segmented control is ink, not gold.
- Borders: `border-stone-200/60` (translucent) in light mode; solid `dark:border-stone-700` in dark mode (translucent dark borders vanish against the dark page).

### File naming

- Components: `PascalCase.jsx`
- Services, utils, hooks: `camelCase.js` / `camelCase.jsx`

## Key Reference Files

- **`docs/DATA_MODEL.md`** — authoritative DB schema with all table/column names and types. Always check this before writing queries or defining data shapes.
- **`docs/STYLE_GUIDE.md`** — full design system including color tokens, typography scale, and component patterns.
- **`docs/SECURITY.md`** — security invariants (RLS, input validation, etc.).
- **`sql_scripts/README.md`** — current shared setup sequence. Top-level SQL
  supplies the base and required feature/RPC/policy definitions.
- **`sql_scripts/migrations/`** — historical upgrades/repairs whose effects are
  already represented in current setup; do not run them on fresh databases.
- **`sql_scripts/local/`** — Postgres auth/role compatibility shim, initialization order (`apply_order.txt`), and grants.

## Database Change Workflow

Whenever you add, rename, or remove a column, table, function, or RLS policy, you **must** update these three things together:

1. **`docs/DATA_MODEL.md`** — update the affected table definition, constraints, RLS note, and the version/date at the bottom of the file.

2. **The relevant SQL script** — choose the right file:
   - New table → add creation to the applicable base script and a migration in `sql_scripts/migrations/<feature>.sql` for existing databases
   - New column on an existing table → add the column to the applicable base script so fresh installs include it, AND create a separate `ALTER TABLE` migration in `sql_scripts/migrations/<feature>.sql`
   - RLS policy fix → create `sql_scripts/migrations/<description>_rls.sql` using `DROP POLICY IF EXISTS` + `CREATE POLICY` (not `IF NOT EXISTS`), AND update base policies and `sql_scripts/rls_complete.sql` to match
   - New RPC function → add to the appropriate current feature script, preserve an upgrade path for existing databases, and document in `DATA_MODEL.md`

3. **The service layer** — if a column or table name changed, update the corresponding file in `src/services/`.

Add each new migration to the list in `scripts/sql-layout.test.js`.

For any new table or function, ensure its current
shared setup script is represented in `sql_scripts/local/apply_order.txt` in
dependency order. Use `sql_scripts/local/` only for local-specific compatibility
SQL; do not duplicate shared migrations. Historical upgrades stay out of fresh
initialization once their effects are in current setup. The database image must
bundle both setup and migration paths. `99_grants.sql` supplies default grants
to future public objects created by the database owner. Init scripts run only
on a fresh volume; apply upgrades manually to existing volumes with `psql`.

### RLS authoring rules

- For tables with soft deletes (`deleted_at`), always split `USING` and `WITH CHECK` on UPDATE policies:
  - `USING`: include `deleted_at IS NULL` (can only update live rows)
  - `WITH CHECK`: do **not** include `deleted_at IS NULL` (must allow soft-delete writes that set the column)
- Never use `IF NOT EXISTS` for policies in `rls_complete.sql` — use `DROP POLICY IF EXISTS` + `CREATE POLICY` so re-running the script fixes existing incorrect policies.

## DB Change Checklist

When adding, renaming, or removing any column, table, function, or RLS policy:

1. ☐ `docs/DATA_MODEL.md` updated (table definition, constraints, RLS note, version/date)
2. ☐ Current base/feature SQL and existing-database migration updated; local fresh-install order and image packaging include required setup, without replaying historical fixes
3. ☐ Service layer updated (`src/services/` file for the affected table)
4. ☐ RLS policies use `DROP POLICY IF EXISTS` + `CREATE POLICY` (no `IF NOT EXISTS`)
5. ☐ Soft-delete tables (`transactions`, `split_expenses`): UPDATE policy `USING` includes `deleted_at IS NULL`; `WITH CHECK` does **not**
6. ☐ New migrations are manually applied with `psql` to existing database volumes
