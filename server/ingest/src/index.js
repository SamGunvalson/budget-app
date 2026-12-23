// Long-running ingest service: poll the Gmail label on an interval.

import pg from "pg";
import { configProblems, loadConfig } from "./config.js";
import { createDb } from "./db.js";
import { createGmailClient } from "./gmail.js";
import { createLogger } from "./log.js";
import { createAccessTokenSource, ReauthorizeError } from "./oauth.js";
import { createStore } from "./store.js";
import { pollOnce } from "./worker.js";

const config = loadConfig();
const log = createLogger(config.logLevel);
const problems = configProblems(config, { database: true, google: true, user: true });
if (problems.length) {
  for (const p of problems) log("error", p);
  process.exit(1);
}

const store = createStore(config.dataDir);
const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 2 });
pool.on("error", (err) => log("warn", `idle database client error: ${err.message}`));
const db = createDb(pool, config.userId);
const tokens = createAccessTokenSource({
  clientId: config.googleClientId,
  clientSecret: config.googleClientSecret,
  loadToken: () => store.loadToken(),
});
const gmail = createGmailClient({ tokens });

let stopping = false;
let wake = () => {};
const sleep = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms);
  wake = () => {
    clearTimeout(timer);
    resolve();
  };
});

const shutdown = (sig) => {
  if (stopping) return;
  stopping = true;
  log("info", `${sig} received, stopping`);
  wake();
};
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

log("info", `polling Gmail label "${config.gmailLabel}" every ${config.pollSeconds}s`);
const cache = {};
let failures = 0;
while (!stopping) {
  let delay = config.pollSeconds * 1000;
  try {
    const { processed, outcomes } = await pollOnce({ gmail, db, store, config, log, cache });
    if (processed) log("info", `processed ${processed} message(s): ${JSON.stringify(outcomes)}`);
    failures = 0;
  } catch (err) {
    failures += 1;
    if (err instanceof ReauthorizeError) {
      log("error", `${err.message} Retrying in 30 minutes.`);
      delay = 30 * 60_000;
    } else {
      if (err?.status === 404) cache.labelId = undefined;
      delay = Math.min(delay * 2 ** Math.min(failures, 5), 30 * 60_000);
      log("error", `poll failed (${failures} in a row): ${err.message}. Next try in ${Math.round(delay / 1000)}s.`);
    }
  }
  if (!stopping) await sleep(delay);
}

await pool.end().catch(() => {});
process.exit(0);
