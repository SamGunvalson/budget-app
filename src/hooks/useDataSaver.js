/**
 * Phase 7 — Data-saver detection.
 *
 * Returns `true` when the user or device has indicated that background data
 * usage should be minimised.  Checks (in order):
 *
 *  1. `navigator.connection.saveData`    — Android / Chrome data-saver toggle.
 *  2. CSS `prefers-reduced-data: reduce` — emerging media query (spec stage).
 *  3. `navigator.connection.effectiveType` — treats "slow-2g" and "2g" as
 *     "metered enough to conserve."
 */

function getSnapshot() {
  // 1. Explicit save-data flag
  const conn =
    navigator.connection ??
    navigator.mozConnection ??
    navigator.webkitConnection;
  if (conn?.saveData) return true;

  // 2. CSS media query (spec-stage; supported in limited browsers)
  if (
    typeof matchMedia === "function" &&
    matchMedia("(prefers-reduced-data: reduce)").matches
  ) {
    return true;
  }

  // 3. Very slow effective connection type
  if (conn?.effectiveType === "slow-2g" || conn?.effectiveType === "2g") {
    return true;
  }

  return false;
}

/** Used by service code (sync.js, cache.js) outside React. */
export function isDataSaver() {
  return getSnapshot();
}
