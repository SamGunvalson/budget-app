// Ingest service commands:
//   authorize        one-time Google sign-in; stores a refresh token in DATA_DIR
//   check            verify Gmail access, the label and the database connection
//   once [--days N]  run a single poll and exit; --days re-reads the last N days
//   parse <file.eml> parse a saved email offline (no Gmail, no database)
//   health           exit 0 when the last poll succeeded recently (Docker health check)

import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { configProblems, loadConfig, parseRescanDays, userStatusProblem } from "./config.js";
import { createLogger } from "./log.js";
import { parseEmail } from "./mime.js";
import { parseAlert } from "./parsers/index.js";
import { categoryHints } from "./hints.js";
import {
  buildAuthUrl,
  createAccessTokenSource,
  createPkce,
  exchangeCode,
  parseRedirectInput,
} from "./oauth.js";
import { createStore } from "./store.js";
import { isHealthy } from "./worker.js";

const config = loadConfig();
const store = createStore(config.dataDir);
const [command, ...args] = process.argv.slice(2);

function requireConfig(needs) {
  const problems = configProblems(config, needs);
  if (problems.length) {
    for (const p of problems) console.error(p);
    process.exit(1);
  }
}

async function authorize() {
  requireConfig({ google: true });
  const redirectUri = `http://127.0.0.1:${config.redirectPort}`;
  const { verifier, challenge, state } = createPkce();
  console.log(`
1. Open this address in a browser signed in to the Gmail account with your alerts:

${buildAuthUrl({ clientId: config.googleClientId, redirectUri, challenge, state })}

2. Approve read-only Gmail access. If Google warns the app is unverified, choose
   Advanced → Go to (app name). It is your own app.
3. Your browser then tries to open ${redirectUri}/?... and shows an error page.
   That is expected. Copy the full address from the address bar.
`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const pasted = await rl.question("Paste the address here: ");
  rl.close();
  const code = parseRedirectInput(pasted, state);
  const token = await exchangeCode({
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    redirectUri,
    code,
    verifier,
  });
  store.saveToken(token);
  console.log(`Saved Gmail authorization to ${store.tokenPath}.`);
  await check({ database: false });
}

async function check({ database = true } = {}) {
  requireConfig({ google: true, database, user: database });
  const { createGmailClient } = await import("./gmail.js");
  const tokens = createAccessTokenSource({
    clientId: config.googleClientId,
    clientSecret: config.googleClientSecret,
    loadToken: () => store.loadToken(),
  });
  const gmail = createGmailClient({ tokens });
  await gmail.findLabelId(config.gmailLabel);
  console.log(`Gmail: OK, label "${config.gmailLabel}" found.`);
  if (database) {
    const pg = (await import("pg")).default;
    const { createDb, poolOptions } = await import("./db.js");
    const pool = new pg.Pool(poolOptions(config.databaseUrl, 1));
    try {
      const { rows } = await pool.query(
        `SELECT has_function_privilege('ingest.ingest_card_alert(uuid, text, text, text, bigint, date, text, text[])', 'EXECUTE')
           AND has_function_privilege('ingest.ingest_bill(uuid, text, text, text, bigint, date, text)', 'EXECUTE') AS ok`,
      );
      if (!rows[0]?.ok) throw new Error("connected, but this role cannot run the ingest functions");
      const problem = userStatusProblem(await createDb(pool, config.userId).userStatus());
      if (problem) throw new Error(problem);
      console.log("Database: OK, email import is on for this user.");
    } finally {
      await pool.end();
    }
  }
}

async function once(args) {
  const rescanDays = parseRescanDays(args);
  requireConfig({ google: true, database: true, user: true });
  const pg = (await import("pg")).default;
  const { createDb, poolOptions } = await import("./db.js");
  const { createGmailClient } = await import("./gmail.js");
  const { pollOnce } = await import("./worker.js");
  const pool = new pg.Pool(poolOptions(config.databaseUrl, 1));
  try {
    const tokens = createAccessTokenSource({
      clientId: config.googleClientId,
      clientSecret: config.googleClientSecret,
      loadToken: () => store.loadToken(),
    });
    const result = await pollOnce({
      gmail: createGmailClient({ tokens }),
      db: createDb(pool, config.userId),
      store,
      config,
      log: createLogger(config.logLevel),
      rescanDays,
    });
    console.log(`Processed ${result.processed} message(s): ${JSON.stringify(result.outcomes)}`);
  } finally {
    await pool.end();
  }
}

function parse(file) {
  if (!file) {
    console.error("Usage: parse <file.eml>");
    process.exit(1);
  }
  const result = parseAlert(parseEmail(readFileSync(file, "utf8")));
  if (result.alert?.kind === "purchase") result.alert.categoryHints = categoryHints(result.alert.merchant);
  console.log(JSON.stringify(result, null, 2));
}

function health() {
  process.exit(isHealthy(store.loadState(), config.pollSeconds) ? 0 : 1);
}

const commands = { authorize, check: () => check(), once: () => once(args), parse: () => parse(args[0]), health };
const run = commands[command];
if (!run) {
  console.error("Commands: authorize | check | once [--days N] | parse <file.eml> | health");
  process.exit(1);
}
try {
  await run();
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
