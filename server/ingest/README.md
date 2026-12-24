# Email alert ingest

Turns credit-card purchase alert emails into budget transactions, within about
a minute of the alert arriving. Each one lands with a guessed category and a
**needs review** flag, so you can fix the description or category later.

It also reads utility bills. A bill sets the real amount and due date on a
recurring transaction you created with a placeholder amount.

Supported card alerts (purchases only):

| Issuer | Sender | Alert |
| --- | --- | --- |
| Wells Fargo | `alerts@notify.wellsfargo.com` | "You made a purchase" |
| Capital One / Discover | `capitalone@notification.capitalone.com` | "A new transaction was charged to your account" |

Supported bills:

| Biller | Sender | Email |
| --- | --- | --- |
| Xcel Energy | `noreply@account.xcelenergy.com` | "Your Statement is Ready" |
| CenterPoint Energy | `centerpoint.energy@tmr3.com` | "Your CenterPoint Energy bill is ready" |
| Cities and utilities on InvoiceCloud | `no-reply@invoicecloud.net` | "Invoice# … Notification" |

## How it stays limited to your alerts

- A Gmail filter puts the alerts under one label. The service only ever lists
  that label, and checks that a message still carries it before downloading it.
- Google's read permission (`gmail.readonly`) technically covers the whole
  mailbox. The label limit is enforced by this code, not by Google. The token
  is stored only in the ingest container's volume.
- Each email's sender is checked against Gmail's own DKIM/DMARC verdict.
  Spoofed "bank" emails are logged as `rejected` and never become transactions.
- The service logs in to Postgres as `email_ingest`. That role cannot read or
  write any table: it can call four functions. The three that write act only for
  a user who has turned ingest on; the fourth reports whether it is on. Email bodies are never stored; only the parsed amount,
  date, card's last 4 digits and merchant are kept.
- Container logs contain Gmail message ids and outcomes only.

## Setup

### 1. Gmail label and filter

1. In Gmail, create a label named `budget-alerts`.
2. Create a filter:
   `from:(alerts@notify.wellsfargo.com OR capitalone@notification.capitalone.com OR noreply@account.xcelenergy.com OR centerpoint.energy@tmr3.com OR no-reply@invoicecloud.net)`
   (leave out senders you don't use)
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

Then, in the app, open **Settings → Email import**:

1. Turn on **Import card alerts**.
2. Add each card: the bank, its last four digits and the account it posts to.
3. Optionally choose a fallback category (otherwise an *Uncategorized*
   category is created on first use).
4. Copy your user id (shown at the bottom of that section) into
   `INGEST_USER_ID`.

Alerts for a card with no mapping wait as `unmapped_card`. After you add the
mapping, the settings page offers **Import now** to bring them in.

While **Import card alerts** is off, the service reads no messages. Alerts that
arrive in that time are not imported when you turn it back on; to bring them
in, run `once --days N`. The very first run still looks back 3 days.

Imported transactions are counted right away and flagged for review. They
appear under **Transactions → Imported**, where editing one or choosing
**Mark reviewed** clears the flag.

A charge from a recurring transaction is not added a second time. If exactly
one recurring expense on the card's account has the same amount within 3 days,
the alert is linked to it: it takes the alert's date and is posted. A split one
becomes pending instead, so that confirming it records the split. These rows do
not appear under **Imported**.

When two or more rows fit, such as two $20 subscriptions a day apart, the one
whose payee or description appears in the alert's merchant name is linked. If
the amount differs, or the names don't single out one row, the alert is imported
as usual and you delete the extra one.

### Bills

1. In the app, create a recurring expense for each bill, with any placeholder
   amount and a day near the usual due date.
2. When a bill arrives, it appears under **Settings → Email import → Bills**.
   Choose its recurring transaction once and press **Link**. To link right away
   instead of waiting, label a recent bill and run `once --days 40`.

From then on, each bill updates the occurrence scheduled nearest its due date
(within 15 days): the amount and date change, and it is confirmed as usual.

- A bill with a credit balance or $0 due removes that month's transaction.
- A transaction that is already posted is never changed. The bill is listed as
  *Skipped* with its amount, so you can correct it yourself.
- Several InvoiceCloud invoices can share a sender, such as a city's permit fees.
  Only the account you linked updates; use **Dismiss** for the others.
- Editing the recurring transaction regenerates its rows, then puts the
  received bill amounts back. A row whose scheduled day has passed but whose
  due date has not is kept as it is.

### Bank CSV

You can still import the bank's CSV. A row that matches an emailed transaction
(same account and amount, dates within 3 days) is listed as a possible duplicate
and skipped by default, so the emailed one and your edits stay. If neither the
merchant nor the date matches, it is listed but imported by default. If the final
charge differs from the alert, such as a restaurant tip, the amounts don't
match and both appear.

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
| `check` | Verifies Gmail access, the label, the database role, and that import is on for `INGEST_USER_ID` |
| `once` | Runs a single poll |
| `once --days N` | Re-reads the last N days (up to 365) of the label. Safe to repeat: imported and deleted alerts are not imported again |
| `parse <file.eml>` | Parses a saved email offline and prints the result. Handy for new banks |
| `health` | Docker health check: was the last poll recent and successful? |

## Troubleshooting

- **"Gmail authorization expired or was revoked"**: run `authorize` again. If
  it happens weekly, the OAuth app is still in *Testing* (setup step 2.3).
- **Nothing arrives**: check that the filter applies the label, then look at
  *Recent alerts* in Settings → Email import (or `email_ingest_log`) for the
  message's status.
- **An alert is `skipped` ("Not a purchase alert") or `failed`**: the bank may
  have changed its email. After updating to a version that reads it, run
  `once --days N` to import what was missed.
- **`rejected`**: the email failed Gmail's sender authentication. If a real
  email is rejected, open an issue with the `Authentication-Results`
  header (remove your address first).

## Adding a bank or biller

Add a parser in `src/parsers/` (see `wellsfargo.js`, or
`xcelenergy.js` for a bill), register it in
`src/parsers/index.js`, and add a **synthetic** fixture under `test/fixtures/`:
copy only the structure of a real alert and replace every address, card
number, merchant, location, amount, date and tracking id. This repository is
public.
