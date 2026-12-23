// Environment configuration for the ingest service. Secrets (Google client
// secret, database password) come from the environment, never from the repo.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function int(value, fallback, min, max) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function loadConfig(env = process.env) {
  return {
    databaseUrl: env.DATABASE_URL || "",
    userId: (env.INGEST_USER_ID || "").trim().toLowerCase(),
    gmailLabel: (env.GMAIL_LABEL || "budget-alerts").trim(),
    pollSeconds: int(env.POLL_INTERVAL_SECONDS, 60, 15, 3600),
    // How far back the very first poll looks for labelled alerts.
    initialLookbackDays: int(env.INITIAL_LOOKBACK_DAYS, 3, 1, 30),
    googleClientId: (env.GOOGLE_CLIENT_ID || "").trim(),
    googleClientSecret: (env.GOOGLE_CLIENT_SECRET || "").trim(),
    dataDir: env.DATA_DIR || "/data",
    redirectPort: int(env.OAUTH_REDIRECT_PORT, 8765, 1024, 65535),
    logLevel: (env.LOG_LEVEL || "info").toLowerCase(),
  };
}

/**
 * @param {ReturnType<typeof loadConfig>} config
 * @param {{ database?: boolean, google?: boolean, user?: boolean }} needs
 * @returns {string[]} human-readable problems; empty when usable
 */
export function configProblems(config, needs) {
  const problems = [];
  if (needs.google) {
    if (!config.googleClientId) problems.push("GOOGLE_CLIENT_ID is required");
    if (!config.googleClientSecret) problems.push("GOOGLE_CLIENT_SECRET is required");
  }
  if (needs.database && !config.databaseUrl) problems.push("DATABASE_URL is required");
  if (needs.user && !UUID.test(config.userId)) problems.push("INGEST_USER_ID must be your budget app user id (a UUID)");
  if (needs.google && !config.gmailLabel) problems.push("GMAIL_LABEL must not be empty");
  return problems;
}
