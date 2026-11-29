/**
 * Cache-first reads and table-change events for the offline-aware wrappers.
 *
 * Provides three building blocks used by the offline-aware service wrappers:
 *
 *  1. **`swrRead`** — stale-while-revalidate read helper.
 *     Reads the local Dexie cache and returns it immediately when present.
 *     In parallel, fetches fresh data from the selected backend, updates the
 *     cache, and notifies subscribers. When the cache is empty (cold) the
 *     fetch is awaited so callers always get *some* data on first paint.
 *
 *  2. **Table change events** (`subscribeTable` / `notifyTable`) — a tiny pub/
 *     sub so the query bridge and other consumers can react when a
 *     background revalidation has updated a table.
 *
 *  3. **Revalidating flag** (`subscribeRevalidating` / `getRevalidating`) —
 *     exposes a global "are we currently revalidating in the background?"
 *     boolean that the TopBar shows as a small "Refreshing…" pill. Internally
 *     it's a counter so concurrent revalidations don't race the indicator.
 *
 * Design notes
 * ────────────
 *  - The cache is authoritative for the UI, the network is authoritative for
 *    correctness. We accept showing data that is up to a few seconds stale on
 *    the same tab. The query bridge translates table events into React Query
 *    invalidations; sync pulls reconcile changes from other devices.
 *  - Background fetch errors are *swallowed* (logged at debug level) so a
 *    flaky network never breaks UI. The original network-first code did
 *    rethrow on non-network errors; for SWR reads we deliberately don't —
 *    the user is already looking at cached data.
 *  - Mutations stay in the existing offlineAware/sync paths and call
 *    `notifyTable` directly so the indicator doesn't lie.
 */

import { isConnectivityError } from "./connectivity";

// ── Table change pub/sub ──

const tableListeners = new Map(); // table → Set<fn>

export function subscribeTable(table, fn) {
  let set = tableListeners.get(table);
  if (!set) {
    set = new Set();
    tableListeners.set(table, set);
  }
  set.add(fn);
  return () => set.delete(fn);
}

export function notifyTable(table) {
  const set = tableListeners.get(table);
  if (!set || set.size === 0) return;
  // Fire asynchronously so notify() can be called inside a transaction
  // without holding listeners up.
  queueMicrotask(() => {
    for (const fn of set) {
      try {
        fn(table);
      } catch (err) {
        // Listener bugs must not break the cache layer.
        console.warn(`[cache] table listener for ${table} threw:`, err);
      }
    }
  });
}

// ── Revalidating indicator (counter-backed boolean) ──

let _revalidatingCount = 0;
const revalidatingListeners = new Set();

function emitRevalidating() {
  const value = _revalidatingCount > 0;
  queueMicrotask(() => {
    for (const fn of revalidatingListeners) {
      try {
        fn(value);
      } catch (err) {
        console.warn("[cache] revalidating listener threw:", err);
      }
    }
  });
}

export function getRevalidating() {
  return _revalidatingCount > 0;
}

export function subscribeRevalidating(fn) {
  revalidatingListeners.add(fn);
  return () => revalidatingListeners.delete(fn);
}

function beginRevalidate() {
  _revalidatingCount++;
  if (_revalidatingCount === 1) emitRevalidating();
}

function endRevalidate() {
  _revalidatingCount = Math.max(0, _revalidatingCount - 1);
  if (_revalidatingCount === 0) emitRevalidating();
}

// ── In-flight de-duplication ──
// If a swrRead with the same key is already revalidating, we piggy-back on it
// rather than starting a second identical server request.
const inflight = new Map(); // key → Promise

// ── Mirror epoch ──
// Bumped whenever the offline mirror is wiped for another account (see
// `clearAllOfflineData`). A fetch started under an earlier epoch was made for
// the previous account: its result must not be cached, returned to a reader
// of the new account, or shared with one through de-duplication.
let _epoch = 0;

/** The current mirror epoch; compare before writing fetched data locally. */
export function getCacheEpoch() {
  return _epoch;
}

/** Start a new epoch: earlier in-flight fetches can no longer be joined. */
export function bumpCacheEpoch() {
  _epoch++;
  inflight.clear();
}

// ── The SWR read helper ──

/**
 * Stale-while-revalidate read.
 *
 * @template T
 * @param {Object} opts
 * @param {string} opts.key
 *   Unique identifier for the read (used for in-flight de-duplication).
 *   Convention: `"<table>:<filterRepr>"`, e.g. `"transactions:m=4y=2026"`.
 * @param {() => Promise<T>} opts.readCache
 *   Reads the current value from Dexie and returns it. Should never throw —
 *   return an "empty" value instead (e.g. `[]` or `null`).
 * @param {() => Promise<T>} opts.fetchFresh
 *   Fetches the authoritative value from the origin (server). May throw.
 * @param {(data: T, meta: { fetchStartedAt: number }) => Promise<void>} opts.writeCache
 *   Persists fresh data back to Dexie. Errors here are logged but not thrown.
 *   `meta.fetchStartedAt` is the local `Date.now()` from just before the
 *   fetch was issued.
 * @param {string} [opts.table]
 *   Optional table name; when provided, `notifyTable(table)` is called after
 *   a successful revalidation.
 * @param {(data: T) => boolean} [opts.isEmpty]
 *   Override for "is the cache empty?" detection. Defaults to:
 *   `null/undefined` → empty, `Array.length === 0` → empty, otherwise present.
 * @param {boolean} [opts.online=navigator.onLine]
 *   Whether we should attempt the background fetch at all.
 * @returns {Promise<T>} The cached value (or the fresh value when cache is
 *   empty / offline). Callers receive the freshest data we have *right now*;
 *   subsequent updates flow through `subscribeTable`.
 */
export async function swrRead({
  key,
  readCache,
  fetchFresh,
  writeCache,
  table,
  isEmpty = defaultIsEmpty,
  online = typeof navigator !== "undefined" ? navigator.onLine : true,
}) {
  const epoch = _epoch;
  // Always start with the cache — this is the latency win.
  let cached;
  try {
    cached = await readCache();
  } catch (err) {
    console.warn(`[cache] readCache for ${key} failed:`, err);
    cached = null;
  }

  const haveCached = !isEmpty(cached);

  // Offline → return whatever the cache has (possibly empty). No network.
  if (!online) return cached;

  // Phase 7: on metered / data-saver connections, skip the background
  // revalidation when we already have cached data. Cold caches still
  // fetch so the user gets *something* on first load.
  if (haveCached) {
    try {
      const { isDataSaver: checkDataSaver } =
        await import("../hooks/useDataSaver");
      if (checkDataSaver()) return cached;
    } catch {
      /* non-fatal — proceed normally */
    }
  }

  // Cold cache → await the fresh fetch so the caller has data to render.
  if (!haveCached) {
    try {
      const { data: fresh, fetchStartedAt } = await dedupedFetch(
        key,
        fetchFresh,
        epoch,
      );
      // Fetched for an account that is no longer signed in: answer from the
      // mirror as it is now, never with that account's response.
      if (_epoch !== epoch) return readCache().catch(() => null);
      // Write back to cache (best-effort) and notify.
      try {
        await writeCache(fresh, { fetchStartedAt });
      } catch (err) {
        console.warn(`[cache] writeCache for ${key} failed:`, err);
      }
      // An empty answer that leaves the cache empty (e.g. a never-set
      // preference reading null) changed nothing for anyone. Notifying then
      // would invalidate this query, refetch it cold, and notify again in an
      // endless loop of identical requests.
      if (table) {
        let unchanged = false;
        if (fresh == null || isEmpty(fresh)) {
          try {
            unchanged = isEmpty(await readCache());
          } catch {
            unchanged = false;
          }
        }
        if (!unchanged) notifyTable(table);
      }
      return fresh;
    } catch (err) {
      // Nothing cached and the fetch failed.
      // - Backend unreachable (offline, gateway down, expired session): return
      //   the empty cache so the UI keeps rendering — offline is a supported
      //   state and the sync indicator already says so.
      // - Backend rejected the request (a 4xx/5xx answer, e.g. a missing
      //   migration): throw, so the query reports an error and the page can
      //   say "unavailable" instead of showing empty data as if it were real.
      if (!isConnectivityError(err)) throw err;
      console.warn(`[cache] fetchFresh for ${key} failed (cold, unreachable):`, err);
      return cached;
    }
  }

  // Warm cache → return immediately, revalidate in background.
  beginRevalidate();
  dedupedFetch(key, fetchFresh, epoch)
    .then(async ({ data: fresh, fetchStartedAt }) => {
      if (_epoch !== epoch) return; // previous account's response
      try {
        await writeCache(fresh, { fetchStartedAt });
      } catch (err) {
        console.warn(`[cache] writeCache for ${key} failed:`, err);
      }
      // Only notify subscribers when what consumers will read from the cache
      // *after* the write actually differs from what they had *before*.
      //
      // We deliberately compare cache-before vs. cache-after (rather than
      // cached vs. fresh) because the cache layer can legitimately diverge
      // from the server response (offline-pending rows that aren't on the
      // server yet, Dexie-only fields like `_offline`, joined shapes the
      // server doesn't return for filtered queries, etc.).  Comparing the
      // raw fresh response against the cached value would falsely flag those
      // as "changed" on every revalidation, which (via the react-query
      // bridge) would trigger another refetch → another notify → infinite
      // loop of identical server requests.
      if (table) {
        let postCache;
        try {
          postCache = await readCache();
        } catch {
          // If we can't re-read the cache, fall back to notifying so we
          // don't silently drop a real update.
          notifyTable(table);
          return;
        }
        if (!shallowEqualData(cached, postCache)) notifyTable(table);
      }
    })
    .catch((err) => {
      // Background failures are non-fatal — the user is looking at cached data.
      console.debug(`[cache] background fetchFresh for ${key} failed:`, err);
    })
    .finally(endRevalidate);

  return cached;
}

function defaultIsEmpty(value) {
  if (value == null) return true;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/**
 * Equality check for SWR diffing. Used to decide whether a background
 * revalidation actually changed anything before we notify subscribers
 * (and trigger a react-query invalidation cascade).
 *
 * For arrays of objects with an `id` field (the common shape — transactions,
 * accounts, categories, etc.) we sort by id before comparing so that
 * non-deterministic ordering from the server (e.g. PostgreSQL ties on
 * `transaction_date`) doesn't masquerade as a real change. Without this
 * guard, every background revalidation falsely reports "data changed",
 * notifies the bridge, invalidates the query, refetches → infinite loop
 * of identical server requests.
 */
function shallowEqualData(a, b) {
  if (a === b) return true;
  if (a == null || b == null) return false;
  try {
    return canonicalJson(a) === canonicalJson(b);
  } catch {
    return false;
  }
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    // Sort arrays of {id,...} rows by id so order ties don't trigger false diffs.
    if (
      value.length > 0 &&
      typeof value[0] === "object" &&
      value[0] !== null &&
      "id" in value[0]
    ) {
      const sorted = [...value].sort((x, y) => {
        const xi = x?.id;
        const yi = y?.id;
        if (xi === yi) return 0;
        return xi < yi ? -1 : 1;
      });
      return "[" + sorted.map(canonicalJson).join(",") + "]";
    }
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return (
      "{" +
      keys
        .map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k]))
        .join(",") +
      "}"
    );
  }
  return JSON.stringify(value);
}

// Resolves to `{ data, fetchStartedAt }`. `fetchStartedAt` is the local
// `Date.now()` just before the request was issued (the original request's,
// when piggy-backing), so `writeCache` can tell which local rows the response
// could not have known about.
function dedupedFetch(key, fetchFresh, epoch) {
  // Keyed by epoch too, so a read for the new account never joins a request
  // still in flight for the previous one.
  const slot = `${epoch}:${key}`;
  const existing = inflight.get(slot);
  if (existing) return existing;
  const fetchStartedAt = Date.now();
  const promise = Promise.resolve()
    .then(fetchFresh)
    .then((data) => ({ data, fetchStartedAt }))
    .finally(() => {
      if (inflight.get(slot) === promise) inflight.delete(slot);
    });
  inflight.set(slot, promise);
  return promise;
}
