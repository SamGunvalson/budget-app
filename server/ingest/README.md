# Email alert ingest

Turns credit-card purchase alert emails into budget transactions, within about
a minute of the alert arriving. Each one lands with a guessed category and a
**needs review** flag, so you can fix the description or category later.

Supported alerts (purchases only):

| Issuer | Sender | Alert |
| --- | --- | --- |
| Wells Fargo | `alerts@notify.wellsfargo.com` | "You made a purchase" |
| Capital One / Discover | `capitalone@notification.capitalone.com` | "A new transaction was charged to your account" |

## How it stays limited to your alerts

- A Gmail filter puts the alerts under one label. The service only ever lists
  that label and refuses to read a message that doesn't carry it.
- Google's read permission (`gmail.readonly`) technically covers the whole
  mailbox. The label limit is enforced by this code, not by Google. The token
  is stored only in the ingest container's volume.
- Each email's sender is checked against Gmail's own DKIM/DMARC verdict.
  Spoofed "bank" emails are logged as `rejected` and never become transactions.
- The service logs in to Postgres as `email_ingest`. That role cannot read or
  write any table: it can call two functions, which act only for a user who
  has turned ingest on. Email bodies are never stored; only the parsed amount,
  date, card's last 4 digits and merchant are kept.
- Container logs contain Gmail message ids and outcomes only.

## Setup

### 1. Gmail label and filter

1. In Gmail, create a label named `budget-alerts`.
2. Create a filter:
   `from:(alerts@notify.wellsfargo.com OR capitalone@notification.capitalone.com)`
   → **Apply the label** `budget-alerts`. Tick **Also apply filter to matching
   conversations** if you want recent alerts picked up on the first run (it
   looks back 3 days).

### 2. Google Cloud OAuth client

1. At <https://console.cloud.google.com>, create a project, then enable the
   **Gmail API** (APIs & Services → Library).
2. **OAuth consent screen**: user type *External*, fill in the app name and
   your email. Add the scope `.../auth/gmail.readonly`.
3. **Publish the app** (Audience → *Publish app* → In production). It can stay
   unverified. Apps left in *Testing* get refresh tokens that expire after
   7 days, which would stop ingest every week.
4. **Credentials → Create credentials → OAuth client ID**, type **Desktop app**.
   Keep the client id and secret for the next step.

### 3. Configuration

Add to `.env.selfhost` (never commit it):

```bash
COMPOSE_PROFILES=email-ingest
EMAIL_INGEST_PASSWORD=   # openssl rand -hex 32
INGEST_USER_ID=          # step 4
GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
# GMAIL_LABEL=budget-alerts
```

### 4. Database

On an **existing** database, back up, update the images, then:

```bash
docker compose --env-file .env.selfhost exec -T db \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -f /sql_scripts/migrations/email_alert_ingest.sql
docker compose --env-file .env.selfhost exec -T db \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -v email_ingest_password="$EMAIL_INGEST_PASSWORD" \
  -f /sql_scripts/local/email_ingest_login.sql
```

(Export `EMAIL_INGEST_PASSWORD` in your shell first, or paste the value in.) A
**fresh** volume does both automatically when `EMAIL_INGEST_PASSWORD` is set.

Find your user id, then turn ingest on and map each card to an account
(replace the placeholders; `issuer` is `wellsfargo` or `capitalone`):

```bash
docker compose --env-file .env.selfhost exec -T db psql -U postgres -d postgres <<'SQL'
SELECT id FROM auth.users WHERE email = 'you@example.com';

INSERT INTO email_ingest_settings (user_id) VALUES ('<user id>')
  ON CONFLICT (user_id) DO UPDATE SET enabled = TRUE;

INSERT INTO alert_card_mappings (user_id, issuer, card_last4, account_id)
SELECT user_id, 'wellsfargo', '1234', id FROM accounts
WHERE user_id = '<user id>' AND name = '<account name in the app>';
SQL
```

Put the user id in `INGEST_USER_ID`. Alerts for a card with no mapping are
kept as `unmapped_card`; after adding the mapping, run
`SELECT retry_email_alerts();` as that user (the app's settings will offer
this) to import them.

### 5. Authorize Gmail (once)

```bash
docker compose --env-file .env.selfhost run --rm ingest node src/cli.js authorize
```

Open the printed address, approve read-only Gmail access (choose *Advanced →
Go to …* on the unverified-app warning; it's your own app), then copy the
address your browser lands on (an error page at `127.0.0.1`, which is
expected) and paste it into the terminal. The token is saved in the
`budget-ingest-data` volume.

### 6. Start it

```bash
docker compose --env-file .env.selfhost up -d
docker compose --env-file .env.selfhost run --rm ingest node src/cli.js check
docker compose --env-file .env.selfhost logs -f ingest
```

## Commands

`node src/cli.js <command>`:

| Command | What it does |
| --- | --- |
| `authorize` | One-time Google sign-in; saves the refresh token |
| `check` | Verifies Gmail access, the label and the database role |
| `once` | Runs a single poll |
| `parse <file.eml>` | Parses a saved email offline and prints the result. Handy for new banks |
| `health` | Docker health check: was the last poll recent and successful? |

## Troubleshooting

- **"Gmail authorization expired or was revoked"**: run `authorize` again. If
  it happens weekly, the OAuth app is still in *Testing* (setup step 2.3).
- **Nothing arrives**: check that the filter applies the label, then look at
  `email_ingest_log` for the message's status.
- **`rejected`**: the email failed Gmail's sender authentication. If a real
  bank email is rejected, open an issue with the `Authentication-Results`
  header (remove your address first).

## Adding a bank

Add a parser in `src/parsers/` (see `wellsfargo.js`), register it in
`src/parsers/index.js`, and add a **synthetic** fixture under `test/fixtures/`:
copy only the structure of a real alert and replace every address, card
number, merchant location and tracking id. This repository is public.
