// Plain timestamped logging. Never log email contents, merchants or amounts:
// container logs are often shipped elsewhere. Message ids and statuses only.

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

export function createLogger(level = "info") {
  const min = LEVELS[level] ?? LEVELS.info;
  return (lvl, message) => {
    if ((LEVELS[lvl] ?? LEVELS.info) < min) return;
    const line = `${new Date().toISOString()} ${lvl.toUpperCase()} ${message}`;
    (lvl === "error" || lvl === "warn" ? console.error : console.log)(line);
  };
}
