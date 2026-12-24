# Budget App data model

This is the reference for database fields, relationships, and service contracts.
Executable SQL in [`sql_scripts/`](../sql_scripts/) defines installation and
migration behavior; do not copy schema-creation SQL from documentation.
See the [setup guide](./SETUP_GUIDE.md) for backend-specific installation and upgrades.

## Core principles

- Money is integer **cents** (`BIGINT`), never floating-point dollars.
- `DATE` values are `YYYY-MM-DD` strings; parse them as local dates in the UI.
  `TIMESTAMPTZ` values represent instants.
- Transactions and split expenses use `deleted_at`; active reads exclude deleted rows.
- RLS scopes financial data to the authenticated owner or partnership members.
- Database columns use snake_case. The frontend is JavaScript; SQL definitions
  and existing service return shapes are authoritative, not illustrative TypeScript interfaces.

## Database schema

Unless stated otherwise, public table IDs are UUID primary keys defaulting to
`uuid_generate_v4()`. Columns marked **required** are `NOT NULL`; a default
alone does not make a column non-nullable. `created_at` defaults to `now()`.

### Auth users (not a public `users` table)

Public ownership foreign keys reference **`auth.users(id)`**. There is no
app-defined public `users` table with currency/timezone columns; UI preferences
live in `user_preferences`.

The [auth compatibility shim](../sql_scripts/local/README.md) supplies:

| Table | Fields |
| --- | --- |
| `auth.users` | `id UUID` PK, default `gen_random_uuid()`; required unique lowercase `email TEXT`; required `encrypted_password TEXT`; required `created_at`, `updated_at TIMESTAMPTZ` default `now()`; nullable `last_sign_in_at TIMESTAMPTZ` |
| `auth.refresh_tokens` | `id UUID` PK, default `gen_random_uuid()`; required `user_id UUID` FK to auth users with cascade delete; required unique `token_hash TEXT`; required `family_id UUID`; nullable `parent_id UUID`, `revoked_at TIMESTAMPTZ`, `user_agent TEXT`; required `expires_at TIMESTAMPTZ`; required `created_at TIMESTAMPTZ` default `now()` |

Refresh tokens are stored as hashes; `user_id` and `family_id` are indexed.
Only `auth_admin` (besides the owner) has auth-table CRUD. PostgREST exposes
only `public`, never auth tables. `anon` and `authenticated` have auth-schema
usage and helper execution, not auth-table access.

Local STABLE helpers `auth.uid()`, `auth.jwt()`, `auth.email()`, and `auth.role()`
read PostgREST JWT claims; `auth.uid()` supports both individual legacy claim
settings and `request.jwt.claims`. Missing/empty subject settings yield NULL.
`authenticator` is LOGIN NOINHERIT with membership in the two API roles.
Default public grants apply to objects created by the database owner.

### Table: `categories`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `name` | TEXT | Required |
| `type` | TEXT | Required; `income`, `needs`, `wants`, `savings`, `transfer` |
| `color` | VARCHAR(7) | Default `#3B82F6` |
| `icon` | TEXT | Nullable |
| `is_active` | BOOLEAN | Default true; false marks deletion |
| `is_archived` | BOOLEAN | Required; default false; retirement from new-entry choices |
| `sort_order` | INTEGER | Default 0 |
| `created_at` | TIMESTAMPTZ | Default `now()` |
| `updated_at` | TIMESTAMPTZ | Default `now()`; added/trigger-maintained by sync migration |

The executable base has `UNIQUE(user_id, name, is_active)` (not a partial
unique index). Active rows have user and `(user_id, type, sort_order)` indexes.
RLS enforces ownership. Archiving preserves `is_active`, name reservation,
ownership, type, and historical references.

`set_category_archived(p_category_id UUID, p_archived BOOLEAN)` returns the
updated category row, requires authentication and an owned active category,
and is executable by `authenticated`. Archiving is online-only in the client;
restoration may queue offline.

The invoker `guard_category_archiving()` trigger serializes archive/reference
writes per owner with an advisory transaction lock. Category, recurring, and
quick-template preference writes reject archived categories referenced by live,
effectively unpaused schedules or saved quick templates. Group parent pause
state is respected; linked transfers also depend on the `Account Transfer`
companion category. Errors identify blockers.

The invoker `guard_transaction_category_archive()` trigger rejects new
transactions or category changes targeting an archived category, including
stale queued writes. Edits retaining the original category are allowed.
Historical filters retain archived categories. Saved budget allocations stay
editable across the same year; budget copy/import may retain archived categories.
See [archiving behavior](./SETUP_GUIDE.md#category-archiving).

### Table: `user_preferences`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `preference_key` | TEXT | Required |
| `preference_value` | JSONB | Required; default `{}` |
| `created_at`, `updated_at` | TIMESTAMPTZ | Default `now()` |

Unique `(user_id, preference_key)`; index on `user_id`; owner-scoped RLS.
Preference values are application JSON, not separate database columns.
Examples include `type_group_order`, `favorite_accounts`, theme preferences,
`playground_scenarios`, `quick_transaction_templates`, and
`payee_consistency_ignored` (`{ payees: string[] }` of normalized payee names
hidden from the Reports mixed-category payee check).

`home_tracking` holds the Accounts → Home tab: `{ homes: [...] }`, each home
with `name`, `purchase_date`, `purchase_price`, dated `valuations`
(`{ id, date, value, note }`), dated `costs` (`{ id, effective_date,
property_tax_annual, insurance_annual, pmi_monthly, hoa_monthly }`; the newest
entry on or before a date applies), and an optional fixed-rate `mortgage`
(`original_principal`, `annual_rate_milli` in thousandths of a percent,
`term_months`, `first_payment_date`, optional `monthly_pi_override`,
`extra_monthly`/`extra_monthly_start`, one-off `extra_payments`
`{ id, date, amount, note }`, and statement `balance_checkpoints`
`{ id, date, balance }` that re-anchor the projection). Amounts are cents.
Homes are deliberately not accounts and never count toward net worth; the
schedule is computed client-side in
[amortization](../src/utils/amortization.js). See
[home tracking](../src/utils/homeTracking.js) for normalization.

`retirement_plan` holds the Retirement page: `me` (`birth_year`, `end_age`),
an optional manually entered `partner` (`name`, `birth_year`, `end_age`,
`portfolio`, `annual_savings`; partner accounts are not readable under RLS),
`account_ids` (null = every open `retirement`/`brokerage` account),
`assumptions` (`stock_pct`, `expense_bp`, `projection_real_return_bp`,
`swr_bp`; basis points), `target_success_pct`, `active_scenario_id`, and
`scenarios` (`id`, `name`, nullable `annual_spending`/`annual_savings` where
null means the trailing-12-month actuals, nullable `retire_age` where null
means solve for the earliest age meeting the target, `spending_model`
`{ type: 'constant' | 'percent' | 'guardrails', ... }`, and `income_streams`
`{ id, name, owner: 'me' | 'partner', start_age, annual, inflation_adjusted,
kind: 'social_security' | 'ordinary' | 'none' }`), and a `withdrawal_strategy`
`{ type: 'conventional' | 'fill' | 'ladder', bracket_top }` (bracket_top is
`deduction`, `10`, `12`, `22` or `24`). `tax` holds `enabled`, `filing_status`
(null = married filing jointly with a partner, else single), `state_rate_bp`,
per-account `accounts` (`{ [account_id]: { treatment: 'taxable' |
'traditional' | 'roth' | 'hsa', roth_pct, basis_pct } }`; unset accounts use
the default for their type), the partner portfolio's `partner_treatment`, and
`contribution_mix` (`{ tx, tr, ro, hs }` whole percents summing to 100, or null
to split savings like today's balances). Federal figures live in
[tax tables](../src/data/taxTables.js) and the yearly tax and withdrawal
logic in [retirement tax](../src/utils/retirementTax.js).
Amounts are cents in today's dollars. The backtest runs client-side in
[retirement](../src/utils/retirement.js) against bundled annual market history
([historical returns](../src/data/historicalReturns.js)); see
[retirement plan](../src/utils/retirementPlan.js) for normalization.

Quick templates store label/description/payee, account/category IDs,
`is_income`, and optional `is_split`, `split_method`, `split_payer`,
`split_partner_share_pct`. Amount is entered when posting, not saved in the
template. See [quick transactions](../src/services/quickTransactions.js).

### Table: `budget_plans`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `month` | INT | Required; 1-12 |
| `year` | INT | Required; 2020-2100 |
| `name` | TEXT | Nullable |
| `total_income` | BIGINT | Default 0; expected income in cents |
| `created_at`, `updated_at` | TIMESTAMPTZ | Default `now()` |

Unique `(user_id, month, year)`; index `(user_id, year DESC, month DESC)`;
owner-scoped RLS.

### Table: `budget_items`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `budget_plan_id` | UUID | Required; FK to `budget_plans`, cascade delete |
| `category_id` | UUID | Required; FK to `categories`, restrict delete |
| `planned_amount` | BIGINT | Required; >= 0 cents |
| `notes` | TEXT | Nullable |
| `updated_at` | TIMESTAMPTZ | Default `now()`; added/trigger-maintained by sync migration |

Unique `(budget_plan_id, category_id)`; indexes on each foreign key.
RLS checks parent budget-plan ownership, not a nonexistent `budget_items.user_id`.

### Table: `accounts`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `name` | TEXT | Required |
| `type` | TEXT | Required; `checking`, `savings`, `credit_card`, `retirement`, `brokerage`, `loan`, `mortgage` |
| `starting_balance` | BIGINT | Default 0 cents |
| `is_active` | BOOLEAN | Default true |
| `closed_at` | DATE | Nullable; NULL means open |
| `statement_close_day` | INT | Nullable; 1-31 when set |
| `payment_due_day` | INT | Nullable; 1-31 when set |
| `payment_account_id` | UUID | Nullable; FK to accounts, set NULL on delete; must differ from `id` |
| `created_at`, `updated_at` | TIMESTAMPTZ | Default `now()` |

Active rows have a user index and unique `(user_id, name)` index.
RLS enforces ownership.

The statement-cycle columns describe when a credit
card's statement closes, when its payment is due, and which account pays it.
They feed the cashflow forecast and statement-payment recurring templates
(`recurring_templates.pays_statement_balance`); payments are generated by the
client recurring service, not the database. Days past a short month's end are treated as that month's last day.
A paying account that is inactive or closed is treated as unset.
`get_account_balances` returns these columns alongside the balance fields.

Assets are checking, savings, retirement, brokerage;
liabilities are credit cards, loans, mortgages. Assets add income and subtract
expenses; liabilities add charges and subtract payments.

### Table: `transactions`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `account_id`, `category_id` | UUID | Required; respective FKs, restrict delete |
| `amount` | BIGINT | Required; nonzero cents |
| `description` | TEXT | Required |
| `payee` | TEXT | Nullable |
| `transaction_date` | DATE | Required |
| `is_income` | BOOLEAN | Default false; direction, not sufficient for classification |
| `transfer_group_id` | UUID | Nullable; links transfer legs |
| `status` | TEXT | Required; default `posted`; `projected`, `pending`, `posted` |
| `recurring_template_id` | UUID | Nullable; FK to recurring templates, set NULL on delete |
| `recurring_occurrence_date` | DATE | Nullable; original schedule date, unchanged by date edits |
| `amount_locked` | BOOLEAN | Required; default false; true once the user edits a generated statement payment's amount |
| `occurrence_skipped` | BOOLEAN | Required; default false; set by `soft_delete_transaction` when a recurring occurrence is deleted, so it is not regenerated. Projection cleanup leaves it false |
| `needs_review` | BOOLEAN | Required; default false; true for rows created automatically (email alerts) until the user reviews them |
| `source_ref` | TEXT | Nullable; 1–200 chars; origin of an automatic row, `email:<gmail message id>` |
| `created_at`, `updated_at` | TIMESTAMPTZ | Default `now()` |
| `deleted_at` | TIMESTAMPTZ | Nullable soft-delete timestamp |

Live-row indexes cover user/date, category, account, transfer group, and
user/month; there is also a user/status/date index. `(user_id, source_ref)` is unique where
`source_ref` is not null, **including deleted rows**, so a deleted imported
transaction is never re-imported. A partial `(user_id, transaction_date DESC)`
index covers live rows with `needs_review`.

The invoker `transactions_review_guard()` BEFORE UPDATE trigger (installed by
[email_ingest.sql](../sql_scripts/email_ingest.sql)) keeps `source_ref`
unchanged, never lets an update set `needs_review` (only ingest inserts flag
rows, so a stale offline copy cannot re-flag a reviewed row), and clears it
when an update changes a flagged row's category, description, payee, amount,
account, date, or `is_income`. Clients mark a row reviewed by updating
`needs_review` to false. Recurring deduplication is
unique `(recurring_template_id, recurring_occurrence_date, account_id)` for
live rows with non-null template and occurrence. Account ID permits two transfer
legs for the same occurrence. The core base also includes the generation
lookup index; aggregation SQL adds account/date and user/category/date indexes.

Authenticated transaction SELECT/UPDATE `USING` requires ownership and
`deleted_at IS NULL`; UPDATE `WITH CHECK` checks ownership without the live-row
condition. INSERT checks ownership; DELETE preserves owner-only hard deletes.
The shared `soft_delete_transaction(txn_id UUID)` returns void and updates only
owned live rows under SECURITY DEFINER with fixed search path. It also sets
`occurrence_skipped = (recurring_template_id IS NOT NULL)`, marking user-deleted
recurring occurrences. Execution is revoked from PUBLIC/anon and granted to
authenticated. Repeat/missing-ID calls do not change rows. Never restore the legacy permissive FOR ALL policy.

`get_deleted_transaction_ids(p_since TIMESTAMPTZ)` returns a JSONB array of the
ids (no other columns) of the caller's soft-deleted transactions with
`updated_at > p_since`, ordered by `(updated_at, id)`; a NULL `p_since` returns
`[]`. It is SECURITY DEFINER with fixed search path because SELECT RLS hides
deleted rows; ownership (`user_id = auth.uid()`) is explicit. Execution is
revoked from PUBLIC/anon and granted to authenticated. Incremental sync uses it
to prune transactions deleted on other devices.

`get_skipped_recurring_occurrences(p_from DATE)` returns a JSONB array of
distinct `{recurring_template_id, occurrence_date}` objects for the caller's
soft-deleted rows with `occurrence_skipped`, where `occurrence_date` is
`COALESCE(recurring_occurrence_date, transaction_date)` and is on or after
`p_from`. It is STABLE SECURITY DEFINER with fixed search path and explicit
ownership (`user_id = auth.uid()`); execution is revoked from PUBLIC/anon and
granted to authenticated. Projection generation adds these keys to its dedup set
so user-deleted occurrences are not recreated; a missing RPC (PGRST202) is
treated as no skipped occurrences.

`soft_delete_recurring_projections(p_template_ids UUID[], p_transaction_ids UUID[],
p_from_date DATE)` returns the integer count of soft-deleted rows. It requires
authentication, a non-null local-date cutoff, and at least one non-null ID array.
When both arrays are supplied their filters intersect; an empty array matches
nothing. The fixed-search-path SECURITY DEFINER RPC only updates owned, live
recurring rows with projected/pending status on or after the cutoff, preserving
posted transactions and past rows. Execution is authenticated-only. Template
refresh, pause and resume pass template-family IDs (including inactive children)
with the IDs of rows scheduled for today or later: a row whose original
occurrence has passed but was moved to an upcoming date is kept, because
generation would not recreate it. Deleting a template clears those too. Orphan cleanup
uses transaction IDs and tomorrow's cutoff. No transaction policies are widened.

### Table: `recurring_templates`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `account_id`, `category_id` | UUID | Required; respective FKs, restrict delete |
| `description` | TEXT | Required |
| `payee` | TEXT | Nullable |
| `amount` | BIGINT | Required cents |
| `is_income`, `is_transfer` | BOOLEAN | Default false |
| `to_account_id` | UUID | Nullable; FK to accounts, set NULL on delete |
| `to_amount` | BIGINT | Nullable; when set, destination must exist and amount > 0 |
| `frequency` | TEXT | Required; `weekly`, `biweekly`, `semi_monthly`, `monthly`, `quarterly`, `yearly`, `custom` |
| `day_of_month`, `day_of_month_2` | INT | Nullable; 1-31 when set |
| `day_of_week` | INT | Nullable; 0-6 when set |
| `custom_interval` | INT | Nullable; >= 1 when set |
| `custom_unit` | TEXT | Nullable; `days`, `weeks`, `months` |
| `start_date` | DATE | Required |
| `end_date`, `last_applied`, `projected_through` | DATE | Nullable |
| `group_id` | UUID | Nullable; FK to parent recurring template, cascade delete |
| `is_group_parent` | BOOLEAN | Default false |
| `group_order` | INT | Default 0 |
| `auto_confirm` | BOOLEAN | Required; default true |
| `is_paused` | BOOLEAN | Default false |
| `is_active` | BOOLEAN | Default true |
| `is_split` | BOOLEAN | Required; default false |
| `split_method` | TEXT | Nullable; `equal`, `full`, `custom` |
| `split_payer` | TEXT | Nullable; `me`, `partner` |
| `split_partner_share_pct` | INT | Nullable; 0-100 |
| `pays_statement_balance` | BOOLEAN | Required; default false; only on non-group transfers |
| `created_at` | TIMESTAMPTZ | Default `now()` |
| `updated_at` | TIMESTAMPTZ | Default `now()`; added/trigger-maintained by sync migration |

Transfers require `to_account_id`. Active user/group indexes and a destination
account index support lookup; RLS enforces ownership.

Group parents carry administrative defaults and the computed absolute net of
children for display; only children generate transactions. The database
`category_id` is required even for parent rows. Child account/payee/schedule
inheritance is implemented by the [recurring service](../src/services/recurring.js).
Split configuration applies to non-transfer, non-group templates.
`to_amount` supports asymmetric incoming transfer amounts.

`pays_statement_balance` marks a credit card payment template
(`statement_payment_is_plain_transfer`: transfer, not a group parent or child).
The [recurring service](../src/services/recurring.js) ignores its `amount` and
schedule fields: occurrences fall on the destination card's due dates and each
amount is the pay-in-full statement balance from
`computeStatementPayments` in [cashflowScenario.js](../src/utils/cashflowScenario.js).
Closed statements with a balance generate `pending` payments; the open cycle and
later cycles generate `projected` estimates only when the card has charges
(including projected recurring charges) in them; zero-balance cycles generate
nothing. Unposted rows are recalculated until posted unless
`transactions.amount_locked` is true; amount edits to these rows set the lock.

### Table: `partnerships`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_a_id` | UUID | Required inviter; FK to auth users, cascade delete |
| `user_b_id` | UUID | Nullable invitee; FK to auth users, cascade delete |
| `invited_email` | TEXT | Required |
| `status` | TEXT | Required; default `pending`; `pending`, `active`, `dissolved` |
| `created_at`, `updated_at` | TIMESTAMPTZ | Default `now()` |
| `user_a_seen_at`, `user_b_seen_at` | TIMESTAMPTZ | Nullable notification watermarks |

Unique active unordered user pair; unique pending inviter/email pair; at most
one active partnership per `user_a_id` and per `user_b_id` (partial unique
indexes). Indexes cover both members and pending invited email.
SELECT/UPDATE/DELETE permit members or pending invitees matching the JWT email;
INSERT requires the caller to be the inviter **and** the row to be a `pending`
invite with `user_b_id` NULL. UPDATE applies the same membership/invitation
condition in `WITH CHECK`.

The `trg_partnerships_guard` trigger (`partnerships_guard()`, fixed-search-path
SECURITY DEFINER, BEFORE INSERT OR UPDATE) enforces what RLS cannot:

- `id`, `user_a_id`, `invited_email`, and `created_at` are immutable;
- status may only go `pending` → `active` (by the invited user, whose JWT email
  matches `invited_email` and who becomes `user_b_id`) or `active` → `dissolved`;
  dissolved partnerships cannot be reactivated;
- `user_b_id` changes only as part of an accept;
- a pending invitee can accept but not otherwise update the row;
- a user may be in at most one active partnership in either role (raises
  `23505`).

Writes without an end-user identity (database owner, service role) skip the
transition rules but not the one-active-partnership rule.

`get_partner_email(p_partnership_id UUID)` returns the inviter email only to
`user_b` of that **active** partnership, otherwise NULL. It is a fixed-search-path
SECURITY DEFINER function reading auth users, with PUBLIC execution revoked and
authenticated execution granted. It is created by the split-expense base script,
not a separate partner-email migration.

### Table: `split_expenses`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `partnership_id` | UUID | Required; FK to partnerships, cascade delete |
| `paid_by_user_id` | UUID | Required; FK to auth users, cascade delete |
| `transaction_id` | UUID | Nullable; FK to transactions, set NULL on delete |
| `description` | TEXT | Required |
| `total_amount` | BIGINT | Required; > 0 cents |
| `payer_share`, `partner_share` | BIGINT | Required; >= 0 cents |
| `is_settlement` | BOOLEAN | Default false |
| `expense_date` | DATE | Required; default current date |
| `created_at` | TIMESTAMPTZ | Default `now()` |
| `deleted_at` | TIMESTAMPTZ | Nullable soft-delete timestamp |

Shares must sum to total amount. At most one live row per non-null transaction ID.
Live-row indexes cover partnership/date, payer, and transaction.
RLS scopes operations through partnership membership; inserts require an active
partnership. INSERT and UPDATE `WITH CHECK` also require `paid_by_user_id` to be
a member of the partnership, and INSERT requires a non-null `transaction_id` to
reference one of the caller's own transactions. The `trg_split_expenses_guard`
trigger (`split_expenses_guard()`, BEFORE UPDATE) freezes `partnership_id` and
`transaction_id` for end users (clearing `transaction_id` stays allowed).
SELECT/UPDATE `USING` excludes
deleted rows; UPDATE `WITH CHECK` intentionally does not, allowing soft deletes.
Because PostgreSQL also checks the SELECT policy against the new row of an
UPDATE that reads the table, a direct `deleted_at` UPDATE is rejected; clients
soft-delete through `soft_delete_split_expense(p_split_id UUID, p_partnership_id UUID)`.
It returns void and, under SECURITY DEFINER with fixed search path, updates only
a live row in the given partnership when the caller is a member. Execution is
revoked from PUBLIC/anon and granted to authenticated.

Positive balance means the partner owes the current user. For ordinary expenses,
add `partner_share` when the user paid and subtract it when the partner paid.
For settlements, add `total_amount` when the user paid and subtract when the
partner paid. See the [split service](../src/services/splitExpenses.js).

### Email alert ingest

Card-alert emails become transactions awaiting review; utility bill emails
update the amount and date of a recurring transaction. The ingest service
(`server/ingest`) parses alerts and calls the `ingest` schema as the
`email_ingest` role; see [email_ingest.sql](../sql_scripts/email_ingest.sql).
Users only read and manage the four tables below.

#### Table: `email_ingest_settings`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `user_id` | UUID | Primary key; FK to `auth.users`, cascade delete |
| `enabled` | BOOLEAN | Required; default false |
| `fallback_category_id` | UUID | Nullable; FK to categories, set NULL on delete; category for unmatched merchants |
| `created_at`, `updated_at` | TIMESTAMPTZ | Required; default `now()`; `updated_at` trigger-maintained |

Per-user opt-in: ingest refuses users with no row or `enabled = false`.
Owner-only RLS for all operations; INSERT/UPDATE `WITH CHECK` also requires an
owned fallback category. Its type is not checked there: ingest ignores a
fallback that is not `needs`/`wants`/`savings`, and a type check would block
switching ingest off after the category's type changed.

#### Table: `alert_card_mappings`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `issuer` | TEXT | Required; `^[a-z0-9_]{1,32}$`, e.g. `wellsfargo`, `capitalone` |
| `card_last4` | TEXT | Required; four digits |
| `account_id` | UUID | Required; FK to accounts, cascade delete |
| `created_at`, `updated_at` | TIMESTAMPTZ | Required; default `now()`; `updated_at` trigger-maintained |

Unique `(user_id, issuer, card_last4)`; account index. Owner-only RLS;
INSERT/UPDATE `WITH CHECK` also requires an owned account.

#### Table: `bill_template_mappings`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `issuer` | TEXT | Required; `^[a-z0-9_]{1,32}$`: `xcelenergy`, `centerpoint`, `invoicecloud` |
| `account_last4` | TEXT | Required; last four of the account digits shown in the email |
| `biller` | TEXT | Required; 1–200 chars; name from the bill, part of the match |
| `recurring_template_id` | UUID | Required; unique; FK to recurring templates, cascade delete |
| `created_at`, `updated_at` | TIMESTAMPTZ | Required; default `now()`; `updated_at` trigger-maintained |

Unique `(user_id, issuer, account_last4, lower(biller))`, because one issuer
(InvoiceCloud) serves many billers. Owner-only RLS; INSERT/UPDATE
`WITH CHECK` also requires an owned template.

#### Table: `email_ingest_log`

| Column | Type | Constraint/default |
| --- | --- | --- |
| `id` | UUID | Primary key |
| `user_id` | UUID | Required; FK to `auth.users`, cascade delete |
| `message_id` | TEXT | Required; Gmail message id, `^[A-Za-z0-9_-]{1,128}$` |
| `status` | TEXT | Required; `imported`, `unmapped_card`, `account_unavailable`, `unmapped_bill`, `no_recurring_match`, `rejected`, `skipped`, `failed` |
| `kind` | TEXT | Required; default `purchase`; `purchase` or `bill`. For a bill, `card_last4` is the account's last 4, `transaction_date` the due date, `merchant` the biller, and a NULL `amount` means no payment is due |
| `reason` | TEXT | Nullable; at most 200 chars |
| `issuer`, `card_last4` | TEXT | Nullable; same formats as mappings |
| `amount` | BIGINT | Nullable; positive cents |
| `transaction_date` | DATE | Nullable |
| `merchant` | TEXT | Nullable; 1–200 chars |
| `category_hints` | TEXT[] | Required; default empty; at most 20 category name guesses, reused by `retry_email_alerts()` |
| `transaction_id` | UUID | Nullable; FK to transactions, set NULL on delete |
| `created_at`, `updated_at` | TIMESTAMPTZ | Required; default `now()`; `updated_at` trigger-maintained |

Unique `(user_id, message_id)`; indexes on `(user_id, created_at DESC)` and
`transaction_id`. Stores parsed alert fields only, never email bodies.
`rejected` means the sender failed Gmail's DKIM/DMARC verdict; `skipped` means
an unsupported sender or non-purchase alert. RLS allows owners SELECT and
DELETE only; there are no INSERT/UPDATE policies, so only the definer functions
write it. API grants match: `email_ingest.sql` revokes INSERT/UPDATE from
`authenticated` and grants SELECT and DELETE, and `local/99_grants.sql` revokes the INSERT/UPDATE its blanket table
grant adds on fresh installs.

#### Ingest functions and role

The `ingest` schema is not exposed by PostgREST; PUBLIC has no USAGE, and all
its functions have PUBLIC execution revoked. `email_ingest` (created NOLOGIN;
login is enabled at deployment) has schema USAGE and EXECUTE on exactly four
fixed-search-path SECURITY DEFINER entry points, and no table privileges:

- `ingest.ingest_card_alert(p_user_id UUID, p_message_id TEXT, p_issuer TEXT,
  p_card_last4 TEXT, p_amount BIGINT, p_transaction_date DATE, p_merchant TEXT,
  p_category_hints TEXT[] DEFAULT '{}')` returns JSONB
  `{ status, duplicate, transaction_id }`. It requires an enabled settings row,
  validates input (amount 1 cent–$100M, date within the past 366 and next 7
  days, at most 20 hints), takes the owner's category advisory lock, and
  returns the recorded outcome without changes when the message is already
  logged (unless it was `skipped`/`failed`). Otherwise it maps the card to an
  account (`unmapped_card` when none; `account_unavailable` when closed or
  inactive). If exactly one live recurring expense on that account has the same
  amount, is dated within 3 days of the alert, and is not yet claimed by an
  alert (or, when several do, exactly one of them has a payee or description of
  3+ letters appearing as whole words in the alert's merchant, both compared as
  `ingest.merchant_key`), the log row points to it (`imported`, reason "Matched a recurring
  transaction.") and nothing is inserted; transfer templates are excluded. A
  `projected`/`pending` match and its companion legs take the alert date and
  become `posted`, or `pending` for a split template so that confirming it in
  the app creates the split. Such a row keeps `source_ref` null and is not
  flagged for review. Otherwise it picks a category, inserts a `posted` expense with
  `needs_review = true`, payee and description set to the merchant, and
  `source_ref = 'email:' || message_id` (`ON CONFLICT DO NOTHING`), and upserts
  the log row. If that source's transaction exists but was deleted, nothing
  is created and the outcome is `skipped` ("deleted").
- `ingest.ingest_bill(p_user_id UUID, p_message_id TEXT, p_issuer TEXT,
  p_account_last4 TEXT, p_amount BIGINT, p_due_date DATE, p_biller TEXT)` returns
  the same JSONB and treats repeats the same way. Amount 0 means no payment is
  due; the due date must be within the past 366 and next 120 days. A bill past
  its due date is `skipped`; an account without a mapping for that issuer,
  last four and biller (ignoring case) is `unmapped_bill`.
  Otherwise it takes the template's occurrence scheduled nearest the due date,
  within 15 days (`no_recurring_match` when none). A posted or user-deleted
  occurrence is left alone (`skipped`). An unposted one takes the bill's amount
  and due date, keeps its status and `recurring_occurrence_date`, and is
  confirmed as usual; when no payment is due it is soft-deleted with
  `occurrence_skipped`. Income, transfer and linked-account rows never match.
  The occurrence is locked first, so a confirmation made at the same time wins.
  A bill does not claim its row, so the card alert for its payment still links to it.
- `ingest.record_email_event(p_user_id UUID, p_message_id TEXT, p_status TEXT,
  p_reason TEXT DEFAULT NULL, p_issuer TEXT DEFAULT NULL)` returns void; logs a
  `rejected`/`skipped`/`failed` email for an enabled user, keeping any existing row.
- `ingest.user_status(p_user_id UUID)` returns TEXT `enabled`, `disabled` or
  `not_set_up` (no settings row); read-only, used by the
  service's `check` command and before every poll.

Category choice: the category of the user's latest reviewed, posted,
non-transfer expense dated within the past two years (never the future) whose payee or description has the same
`ingest.merchant_key` (lowercase letters only, digits and punctuation removed;
matches `normalizeMerchant().key` in the ingest service), in an active,
unarchived needs/wants/savings category other than the fallback; else the first
hint naming such a category; else the fallback. The fallback is the configured
category when it is an active, unarchived needs/wants/savings category;
otherwise the user's needs/wants/savings `Uncategorized` category (restored from
archive, or created as a `wants` category; named `Uncategorized purchases` when an
income or transfer category already has the name), which is saved as the fallback only when none
is configured.

`retry_email_alerts()` returns the integer count imported. It requires
authentication, takes the caller's advisory lock, and re-runs the import for
the caller's `unmapped_card`, `account_unavailable`, `unmapped_bill` and
`no_recurring_match` log rows, using their saved `category_hints`. It also
reapplies bills not yet due whose row was cleared by projection cleanup; the app
calls it after a template edit regenerates rows. It is
SECURITY DEFINER with fixed search path and explicit ownership
(`user_id = auth.uid()`); execution is revoked from PUBLIC/anon and granted to
authenticated.

## Aggregation and mutation contracts

All aggregation and batched mutation functions below are SECURITY INVOKER,
retaining RLS. Call them through existing services/hooks rather than duplicating
queries in components. SQL return declarations and service joins define exact shapes.

| Function | Parameters | Result |
| --- | --- | --- |
| `get_transaction_years` | None | Integer array from earliest transaction year through current year + 1 |
| `get_account_balances` | `p_projected_to_date DATE DEFAULT NULL` | Account rows plus `transaction_net`, `balance`, `pending_net`, `projected_balance`, `is_asset` |
| `get_net_worth_history` | `p_projected_to_date DATE DEFAULT NULL` | JSONB history consumed by account services |
| `get_account_balance_history` | `p_account_ids UUID[]`, `p_start DATE`, `p_end DATE` | Rows `{date, balances JSONB, total BIGINT}` |
| `get_plan_vs_actual` | `p_month INTEGER`, `p_year INTEGER`, `p_as_of DATE DEFAULT NULL` | JSONB category plan/actual breakdown |
| `get_plan_vs_actual_ytd` | `p_year INTEGER`, `p_through_month INTEGER`, `p_as_of DATE DEFAULT NULL` | JSONB year-to-date breakdown |
| `get_monthly_spending_trend` | `p_months INTEGER`, `p_end_month INTEGER DEFAULT NULL`, `p_end_year INTEGER DEFAULT NULL`, `p_as_of DATE DEFAULT NULL` | Rows `{key, label, year, month, spent, income, tx_count}` |
| `get_yearly_spending_trend` | `p_years INTEGER`, `p_end_month INTEGER DEFAULT NULL`, `p_end_year INTEGER DEFAULT NULL`, `p_as_of DATE DEFAULT NULL` | Rows `{year, spent, income, tx_count}` |
| `bulk_update_transactions` | `p_updates JSONB` array | JSONB updated rows with category/account joins; absent keys unchanged, explicit null handled per field |
| `update_transfer_legs` | `p_updates JSONB` array of exactly two `{id, ...fields}` objects | JSONB updated rows with category/account joins, in input order. Both ids must be the caller's two live legs of one `transfer_group_id`; the group's live legs are locked `FOR UPDATE` and updated in one statement, so a failure changes neither. Fields as `bulk_update_transactions` plus `is_income`; `amount_locked` can only become true. SECURITY INVOKER, authenticated-only |
| `bulk_update_category_sort_order` | `p_items JSONB` array of ID/sort-order objects | Void |
| `upsert_recurring_group` | `p_parent_id UUID`, `p_parent JSONB`, `p_children JSONB` | Parent UUID; service refetches nested/joined templates. Children with a known `id` are updated, others inserted; on update, previously active children absent from the input are deactivated (`is_active = false`) |

For the four report RPCs, a non-null `p_as_of` (the client's local date)
limits actuals to `posted` rows dated on or before it, excluding projected,
pending, and future-dated rows; NULL counts every live row. The client
equivalent is `isSettledTransaction` in the [helpers](../src/utils/helpers.js).
Reports exclude these rows by default and offer an "Include upcoming" toggle.

The aggregation script also defines immutable `_is_asset_account(p_type TEXT)`.
The mutation script defines invoker `assert_account_open()` and its transaction
BEFORE INSERT trigger, rejecting inserts into closed accounts.
The sync migration defines `set_updated_at()` and BEFORE INSERT OR UPDATE
triggers on all seven synced tables (transactions, categories, accounts, budget
plans/items, preferences, recurring templates), so `updated_at` is always server
time regardless of what a client sends. It also adds
`idx_transactions_user_updated (user_id, updated_at, id)` for incremental pulls. Archive/partner/soft-delete functions are documented with their tables.

`is_income` alone cannot classify reports: genuine income requires an income
category, spending-category credits reduce spend, and income-category debits
reduce income. Transfers are excluded from budgeting totals. Reuse
[classification helpers](../src/utils/helpers.js) and
[aggregation SQL](../sql_scripts/phase3_aggregations.sql).
Services paginate backend reads rather than silently truncate at the default
1,000-row PostgREST limit.

## Offline cache & sync metadata

[`offlineDb.js`](../src/services/offlineDb.js) defines the `BudgetAppOffline`
Dexie database. It mirrors seven public tables: transactions, categories,
accounts, budget plans/items, preferences, and recurring templates.
Partnerships and split expenses are **not** Dexie-mirrored; their query hooks
use the shared services.

Dexie stores every row property; only declared indexes are queryable with
`.where()`. See the executable store declarations for exact indexed fields.
Compound indexes include `[user_id+month+year]`, `[budget_plan_id+category_id]`,
and `[user_id+preference_key]`.

| Local field/store | Contract |
| --- | --- |
| `_offline` | Numeric 1 when pending sync |
| `_action` | `create`, `update`, or `delete` |
| `_offlineAt` | ISO local mutation timestamp used in conflict resolution |
| `_archiveRestore` | Local category-restore marker; stripped before backend writes |
| `sync_meta` | Key `table_name`; `last_synced` ISO pull watermark. The reserved key `__owner__` records the mirror's `user_id` and `server_origin` |
| `rpc_cache` | Key `key`; cached `value` and `updated_at` for derived RPC results |

Sync strips local metadata and joined objects before backend writes, then clears
pending flags on success. Full pulls record a watermark; incremental pulls
use `.gt('updated_at', last_synced)` and advance to the newest returned timestamp.
Empty incremental pulls do not advance it. Transaction pulls also call
`get_deleted_transaction_ids` with the same cutoff, because RLS hides
soft-deleted rows from the incremental SELECT.

A deletion-only incremental pull keeps the previous watermark (deleted ids carry
no server timestamp to cap it).

Before a session is exposed to the app, `AuthContext` calls
`claimOfflineDataFor(userId, serverOrigin)`: a mirror owned by another user or
server, including its pending edits, is wiped in one Dexie transaction. A mirror
from before owner records is kept only if no row belongs to another user and
any queued edits can be attributed (offline creates carry `user_id: null`). If
the check and a wipe both fail, the session is signed out instead of exposed.
The same user signing back in after an expired session keeps their mirror and
queued edits. Each wipe starts a new cache epoch: fetches begun earlier are
neither cached nor shared with the new account's reads, sync pushes/pulls stop,
and sync only runs while the mirror is claimed for the signed-in user. Conflicts use last-write-wins
(server `updated_at` versus local `_offlineAt`). Active/deleted flags allow
local removal reconciliation subject to backend row visibility.

The updated-at migration is required: base creation alone omits timestamps on
categories, budget items, and recurring templates. It adds those columns and
the server-side timestamp triggers for every synced table.

React Query is the in-memory layer above Dexie, with five-minute stale time and
30-minute garbage collection in [queryClient](../src/services/queryClient.js).
Read hooks use `[tableName, ...specifics]` keys. Offline mutations notify table
changes; [queryBridge](../src/services/queryBridge.js) invalidates the seven
mirrored namespaces plus explicitly configured derived dependencies.
Non-mirrored partnership/split queries retain their existing invalidation paths.
See [contributor instructions](../.github/AGENTS.md) for read/write rules.

## SQL migration scripts

Do not squash or delete incremental migrations because fresh installs contain
some of their effects. Existing databases still need the applicable upgrades.
Fresh installs use
[`local/apply_order.txt`](../sql_scripts/local/apply_order.txt), with
roles/auth first and grants last; historical repairs are excluded. Top-level SQL
files participate in current setup (see the
[SQL setup guide](../sql_scripts/README.md));
[`migrations/`](../sql_scripts/migrations/README.md) retains historical upgrades
and repairs.

| Script | Role |
| --- | --- |
| [schema_create.sql](../sql_scripts/schema_create.sql) | Non-rerunnable base CREATEs for seven core tables and soft-delete RPC |
| [split_expenses.sql](../sql_scripts/split_expenses.sql) | Non-rerunnable partnership/split CREATEs and partner-email RPC; after core base |
| [add_updated_at.sql](../sql_scripts/add_updated_at.sql) | Sync columns/triggers; required on fresh installs and unapplied existing databases |
| [category_archiving.sql](../sql_scripts/category_archiving.sql) | Archive column/RPC/guards; after core base and updated-at migration |
| [phase3_aggregations.sql](../sql_scripts/phase3_aggregations.sql) | Aggregation RPCs/helper/indexes; after required columns exist |
| [phase4_mutations.sql](../sql_scripts/phase4_mutations.sql) | Batched writes, atomic transfer-leg updates, transaction deletion feed, skipped recurring occurrence feed, and closed-account guard; follows aggregation installation |
| [email_ingest.sql](../sql_scripts/email_ingest.sql) | Re-runnable email ingest tables, policies, private `ingest` schema/functions, NOLOGIN `email_ingest` role, and `retry_email_alerts`; after phase-4 mutations |
| [rls_complete.sql](../sql_scripts/rls_complete.sql) | Drops/recreates complete policies; requires partnership/split and email ingest tables too |
| [migrations/recurring_occurrence_date.sql](../sql_scripts/migrations/recurring_occurrence_date.sql) | Existing-row backfill and dedup-index replacement; column and both indexes now in core base |
| [migrations/transactions_soft_delete_rls.sql](../sql_scripts/migrations/transactions_soft_delete_rls.sql) | Repairs legacy transaction RLS and installs soft-delete RPC; effects in current core base |
| [migrations/recurring_projection_cleanup.sql](../sql_scripts/migrations/recurring_projection_cleanup.sql) | Installs owner-scoped recurring cleanup RPC; included in current phase-4 mutations |
| [migrations/report_as_of.sql](../sql_scripts/migrations/report_as_of.sql) | Replaces the four report RPCs with `p_as_of` versions; included in current phase-3 aggregations |
| [migrations/card_statement_payments.sql](../sql_scripts/migrations/card_statement_payments.sql) | Adds recurring `pays_statement_balance`/constraint and transaction `amount_locked`; folded into core base |
| [migrations/accounts_closed.sql](../sql_scripts/migrations/accounts_closed.sql) | Adds account `closed_at` and recurring `is_paused`; folded into core base |
| [migrations/asymmetric_transfer.sql](../sql_scripts/migrations/asymmetric_transfer.sql) | Adds recurring `to_amount`/constraint; folded into core base |
| [migrations/custom_interval.sql](../sql_scripts/migrations/custom_interval.sql) | Adds custom schedule columns/checks; folded into core base |
| [migrations/split_recurring.sql](../sql_scripts/migrations/split_recurring.sql) | Adds recurring split columns/checks; folded into core base |
| [migrations/partnership_seen.sql](../sql_scripts/migrations/partnership_seen.sql) | Adds partnership seen timestamps; folded into split base |
| [migrations/split_dedup.sql](../sql_scripts/migrations/split_dedup.sql) | Soft-deletes duplicates and adds live transaction uniqueness; index in split base |
| [migrations/split_fix_rls.sql](../sql_scripts/migrations/split_fix_rls.sql) | Repairs split soft-delete policies; folded into split base and complete RLS |
| [migrations/sync_integrity.sql](../sql_scripts/migrations/sync_integrity.sql) | Server-stamped `updated_at` triggers on all synced tables, the incremental-pull index, `update_transfer_legs`, and `get_deleted_transaction_ids`; included in current updated-at and phase-4 scripts |
| [migrations/recurring_skipped_occurrences.sql](../sql_scripts/migrations/recurring_skipped_occurrences.sql) | Adds transaction `occurrence_skipped`, marks it in `soft_delete_transaction`, and installs `get_skipped_recurring_occurrences`; folded into core base and phase-4 mutations. No backfill |
| [migrations/partnership_hardening_rls.sql](../sql_scripts/migrations/partnership_hardening_rls.sql) | Pending-only partnership inserts, `partnerships_guard` trigger, one-active-partnership indexes, split payer/transaction checks; folded into split base and complete RLS |
| [migrations/email_alert_ingest.sql](../sql_scripts/migrations/email_alert_ingest.sql) | Adds transaction `needs_review`/`source_ref` and their indexes, then includes `email_ingest.sql`; folded into core base and email ingest setup |

The [local SQL README](../sql_scripts/local/README.md) documents local roles,
auth helpers, default grants, initialization, and the legacy local-fix entrypoint
that delegates to the shared transaction repair. Initialization only runs on a
fresh volume. Existing self-hosted volumes require explicit release-specific
`psql` migrations; never apply the whole initializer to an existing database.

## Database change workflow

Update this reference, the applicable base/migration SQL, and affected services
together. Follow the [database checklist](../.github/AGENTS.md#database-change-workflow)
for local compatibility and RLS rules. The
[security guide](./SECURITY.md) explains invariants; the
[archive](./archive/README.md) contains historical plans, not current contracts.

**Document version**: 3.20

**Last updated**: 2026-12-24
