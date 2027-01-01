# Budget App — Claude Code entry point

Architecture, conventions, and the database change workflow live in one shared
file so every AI tool reads the same rules. Do not duplicate them here.

@.github/AGENTS.md

## Verifying changes

- `npm run verify` — lint + unit tests + production build. Run before calling work done.
- `npm test` — fast unit tests only (no Docker or database needed).
- A hook lints each `.js`/`.jsx` file as you edit it; fix what it reports immediately.
- To check UI changes in the running app, sign in with the local dev account
  created by `npm run seed:dev`. Its email and password are in
  `docs/SETUP_GUIDE.md` → *Sample data for development*. You may use it without
  asking, but only against a local dev server. If sign-in fails, the stack may
  not be seeded yet: say so and don't guess other credentials.
- Docker/PostgreSQL tests are pre-approved: run them without asking whenever a
  change touches SQL, RLS, `server/`, or deployment files. See
  *Docker and database tests* below. If you skip one, say it was not run.

### Docker and database tests

Docker runs inside the dev container. You may build images, start disposable
containers, and query or modify the databases inside them.

- `npm --prefix server/auth test` — starts its own throwaway PostgreSQL.
- `npm --prefix server/ingest test` — no database needed.
- Self-host smoke and RLS tests — build the images from the current checkout,
  then run the test, which creates and removes its own Compose project:

  ```bash
  docker build -t thewarguy/budget-app-db:selfhost-test ./sql_scripts
  docker build -t thewarguy/budget-app-auth:selfhost-test ./server/auth
  docker build -t thewarguy/budget-app:selfhost-test .
  node --test scripts/test-selfhost.test.js
  ```

- For ad hoc SQL checks, run a `budget-app-db:selfhost-test` container with a
  unique `budget-test-*` name, throwaway passwords, and no named volume.
- For SQL changes, test both a fresh install and the upgrade path: initialize
  from `main`'s SQL, then apply the new migration.

Limits:

- Never test against, stop, or change the `budget-app` Compose project or its
  `budget-app_budget-db-data` volume. It may hold real data.
- Remove only the containers and volumes you created. Never run
  `docker system prune`, `docker volume prune`, or similar.
- Never push images or read `.env*` files.

## Deploying updates

The live stack runs on Unraid (Compose Manager). When a change needs a
deployment step, give the commands from `docs/SETUP_GUIDE.md` → *Updating on
Unraid (quick steps)* with the real migration filename filled in, and name any
new `docker-compose.yml` entries or variables. Put the same in the PR's
deployment notes. You don't run these commands; the user does.

## Keeping context small

- Read the big references by section, not whole: grep the heading first, then
  read that range. `docs/DATA_MODEL.md`, `docs/STYLE_GUIDE.md`, and
  `docs/SETUP_GUIDE.md` are 25–30 KB each.
- `docs/archive/` is historical. Never treat it as current; skip it unless asked.
- These files are over 1,000 lines — grep for the function, then read a range:
  `src/services/offlineAware.js`, `src/services/recurring.js`,
  `src/pages/TransactionsPage.jsx`, `src/components/budgets/AnnualBudgetTable.jsx`,
  `src/components/transactions/RecurringGroupForm.jsx`.
- Build output, lockfiles, and secrets are blocked in `.claude/settings.json`.

## Delegation

Project agents live in `.claude/agents/`. Use them when the user asks for a
review or verification pass, so the noisy work stays out of the main context:

- `verifier` (Haiku) — runs lint/tests/build, returns only failures.
- `code-reviewer` (Sonnet) — reviews a diff or a named area against project invariants.
- `db-reviewer` (Sonnet) — reviews SQL, RLS, and data-model/service consistency.

Skills: `/db-change` (schema change checklist), `/verify`, `/review-area`.
