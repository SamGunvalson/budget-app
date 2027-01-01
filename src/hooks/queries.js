/**
 * React Query hooks for every cache-first read in the app (Phase 2).
 *
 * Each hook is a thin wrapper around the corresponding `*Offline` function in
 * `services/offlineAware.js`. The query key is always `[tableName, ...specifics]`
 * so the bridge in `services/queryBridge.js` can broad-invalidate everything
 * keyed on a table after a Dexie change.
 *
 * Hook conventions
 * ────────────────
 *  - **`enabled`** — every hook accepts an `enabled` flag (defaults to `true`).
 *    Use it to gate queries on data that isn't ready yet (e.g. don't fetch
 *    `useBudgetItems` until you have a `budgetPlanId`).
 *  - **Default values** — `data` is `undefined` while a query is loading.
 *    Hook docs note the "natural empty" for each shape so call sites can
 *    `useTransactions(filters).data ?? []`.
 *  - **Mutations are NOT in this file.** Mutations remain imperative calls to
 *    `services/offlineAware.js`; they rely on `notifyTable` (fired inside the
 *    mutation wrappers) to invalidate matching queries via the bridge.
 *
 * Why one big file: each hook is ~10 lines and they share a tight invariant
 * (the query-key convention). One file makes it easy to grep for usage and
 * to keep keys aligned across pages.
 */
import { useQueries, useQuery } from "@tanstack/react-query";
import useAuth from "./useAuth";
import {
  getTransactionsOffline,
  getTransactionsForYearOffline,
  getPendingReviewCountOffline,
  getNeedsReviewCountOffline,
  getTransactionYearsOffline,
  getAccountsOffline,
  getAccountBalancesOffline,
  getNetWorthHistoryOffline,
  getMaxProjectedDateOffline,
  getAccountBalanceHistoryOffline,
  getUpcomingTransactionsOffline,
  getRecurringTemplatesOffline,
  getCardPaymentsOffline,
  getCategoriesOffline,
  getUserPreferenceOffline,
  getBudgetPlanOffline,
  getBudgetItemsOffline,
  getPlanVsActualOffline,
} from "../services/offlineAware";
import { getPartnership, getPartnerEmail, getPartnerId } from "../services/partnerships";
import { computeBalance, getSplitExpenses } from "../services/splitExpenses";
import {
  getAlertCardMappings,
  getEmailIngestActivity,
  getBillLinks,
  getEmailIngestSettings,
  getUnlinkedBills,
  isEmailIngestUnavailable,
} from "../services/emailIngest";

// ── Transactions ──────────────────────────────────────────────────────────

/** Query key of `useTransactions(filters)`. */
export const transactionListKey = ({ month, year, status, needsReview, dateFrom, dateTo } = {}) => [
  "transactions",
  "list",
  {
    month: month ?? null,
    year: year ?? null,
    status: status ?? null,
    ...(needsReview ? { needsReview: true } : {}),
    ...(dateFrom || dateTo ? { dateFrom: dateFrom ?? null, dateTo: dateTo ?? null } : {}),
  },
];

/**
 * Transactions for a given month/year (or `viewMode === 'yearly'` via
 * `useTransactionsForYear`). Shape matches `services/transactions.js#getTransactions`
 * — array of rows joined with `categories` and `accounts`.
 */
export function useTransactions(filters = {}, { enabled = true } = {}) {
  return useQuery({
    queryKey: transactionListKey(filters),
    queryFn: () => getTransactionsOffline(filters),
    enabled,
  });
}

/**
 * Transactions for several months, one cached query per month (the same keys
 * as `useTransactions({ month, year })`). `combine` must be a stable function.
 */
export function useTransactionsForMonths(months, { combine } = {}) {
  return useQueries({
    queries: months.map(({ month, year }) => ({
      queryKey: transactionMonthKey(month, year),
      queryFn: () => getTransactionsOffline({ month, year }),
    })),
    combine,
  });
}

/** Query key of one month's transactions. */
export const transactionMonthKey = (month, year) => transactionListKey({ month, year });

/** Query key of one calendar year's transactions. */
export const transactionYearKey = (year) => ["transactions", "year", year];

/** Transactions for an entire calendar year. */
export function useTransactionsForYear(year, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["transactions", "year", year],
    queryFn: () => getTransactionsForYearOffline({ year }),
    enabled: enabled && year != null,
  });
}

/**
 * Transactions for several calendar years, one cached query per year (the
 * same keys as `useTransactionsForYear`, so caches and invalidation are
 * shared). Returns the per-year query results in `years` order.
 */
export function useTransactionsForYears(years, { enabled = true, combine } = {}) {
  return useQueries({
    queries: years.map((year) => ({
      queryKey: transactionYearKey(year),
      queryFn: () => getTransactionsForYearOffline({ year }),
      enabled: enabled && year != null,
    })),
    combine,
  });
}

/** Count of email-imported transactions awaiting review (all dates). */
export function useNeedsReviewCount({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["transactions", "needsReviewCount"],
    queryFn: () => getNeedsReviewCountOffline(),
    enabled,
  });
}

/** Number of `status === 'pending'` transactions for the current user. */
export function usePendingReviewCount({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["transactions", "pendingReviewCount"],
    queryFn: () => getPendingReviewCountOffline(),
    enabled,
  });
}

// ── Accounts ──────────────────────────────────────────────────────────────

export function useAccounts({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["accounts", "list"],
    queryFn: () => getAccountsOffline(),
    enabled,
  });
}

/**
 * Account balances enriched with `balance` / `pending_net` / `projected_balance`
 * / `transaction_net` / `is_asset`. Depends on both `accounts` and
 * `transactions`; the bridge invalidates after either changes.
 */
export function useAccountBalances(
  { projectedToDate } = {},
  { enabled = true } = {},
) {
  return useQuery({
    queryKey: [
      "accounts",
      "balances",
      { projectedToDate: projectedToDate ?? null },
    ],
    queryFn: () => getAccountBalancesOffline({ projectedToDate }),
    enabled,
  });
}

export function useNetWorthHistory(
  { projectedToDate } = {},
  { enabled = true } = {},
) {
  return useQuery({
    queryKey: [
      "accounts",
      "netWorthHistory",
      { projectedToDate: projectedToDate ?? null },
    ],
    queryFn: () => getNetWorthHistoryOffline({ projectedToDate }),
    enabled,
  });
}

export function useMaxProjectedDate({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["accounts", "maxProjectedDate"],
    queryFn: () => getMaxProjectedDateOffline(),
    enabled,
  });
}

export function useAccountBalanceHistory(opts, { enabled = true } = {}) {
  const { accountIds, startDate, endDate } = opts ?? {};
  return useQuery({
    queryKey: [
      "accounts",
      "balanceHistory",
      { accountIds: accountIds ?? null, startDate, endDate },
    ],
    queryFn: () => getAccountBalanceHistoryOffline(opts),
    enabled: enabled && Array.isArray(accountIds) && accountIds.length > 0,
  });
}

/**
 * Active recurring templates (parents with nested `children`). Reads the
 * backend, falling back to the Dexie copy when it is unreachable; the bridge
 * invalidates it when `recurring_templates` changes. Natural empty: `[]`.
 */
export function useRecurringTemplates({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["recurring_templates", "list"],
    queryFn: () => getRecurringTemplatesOffline(),
    enabled,
  });
}

export function useUpcomingTransactions(opts, { enabled = true } = {}) {
  const { accountIds, endDate } = opts ?? {};
  return useQuery({
    queryKey: [
      "transactions",
      "upcoming",
      { accountIds: accountIds ?? null, endDate: endDate ?? null },
    ],
    queryFn: () => getUpcomingTransactionsOffline(opts),
    enabled: enabled && Array.isArray(accountIds) && accountIds.length > 0,
  });
}

/**
 * Posted/pending payments into cards since `startDate` (cashflow forecast).
 * Keyed under `transactions` so transaction writes invalidate it.
 */
export function useCardPayments(opts, { enabled = true } = {}) {
  const { accountIds, startDate } = opts ?? {};
  return useQuery({
    queryKey: [
      "transactions",
      "cardPayments",
      { accountIds: accountIds ?? null, startDate: startDate ?? null },
    ],
    queryFn: () => getCardPaymentsOffline(opts),
    enabled: enabled && Array.isArray(accountIds) && accountIds.length > 0 && !!startDate,
  });
}

// ── Categories ────────────────────────────────────────────────────────────

export function useCategories({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["categories", "list"],
    queryFn: () => getCategoriesOffline(),
    enabled,
  });
}

// ── User preferences ──────────────────────────────────────────────────────

/**
 * Single user preference value. The query key includes the preference key so
 * each preference gets its own cache entry; the bridge invalidates *all*
 * `user_preferences:*` queries when the table changes (cheap — usually a
 * handful of keys per user).
 */
export function useUserPreference(key, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["user_preferences", key],
    queryFn: () => getUserPreferenceOffline(key),
    enabled: enabled && !!key,
  });
}

// ── Budgets ───────────────────────────────────────────────────────────────

export function useBudgetPlan(month, year, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["budget_plans", { month, year }],
    queryFn: () => getBudgetPlanOffline(month, year),
    enabled: enabled && month != null && year != null,
  });
}

export function useBudgetItems(budgetPlanId, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["budget_items", budgetPlanId],
    queryFn: () => getBudgetItemsOffline(budgetPlanId),
    enabled: enabled && !!budgetPlanId,
  });
}

export function useAnnualBudgetData(year, { enabled = true } = {}) {
  const { session } = useAuth();
  const userId = session?.user?.id;
  return useQuery({
    queryKey: ["budget_plans", "annual", userId, year],
    queryFn: async () => {
      const plans = (await Promise.all(
        Array.from({ length: 12 }, (_, index) =>
          getBudgetPlanOffline(index + 1, year),
        ),
      )).filter(Boolean);
      const entries = await Promise.all(
        plans.map(async (plan) => {
          const items = await getBudgetItemsOffline(plan.id);
          const allocations = Object.fromEntries(
            items.map((item) => [item.category_id, item.planned_amount]),
          );
          return [plan.month, { planId: plan.id, allocations }];
        }),
      );
      return Object.fromEntries(entries);
    },
    enabled: enabled && !!userId && year != null,
  });
}

export function usePartnership(userId, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["partnership", userId],
    queryFn: async () => {
      const partnership = await getPartnership();
      if (!partnership) {
        return { partnership: null, partnerEmail: "", partnerId: null };
      }
      const [partnerEmail, partnerId] = await Promise.all([
        getPartnerEmail(partnership, userId),
        Promise.resolve(getPartnerId(partnership, userId)),
      ]);
      return { partnership, partnerEmail, partnerId };
    },
    enabled: enabled && !!userId,
  });
}

export function useSplitExpenses(partnershipId, userId, { enabled = true } = {}) {
  return useQuery({
    queryKey: ["split_expenses", userId, partnershipId],
    queryFn: async () => {
      // One complete (paginated) fetch serves both the list and the balance.
      const expenses = await getSplitExpenses(partnershipId);
      return { expenses, balance: computeBalance(expenses, userId) };
    },
    enabled: enabled && !!partnershipId && !!userId,
  });
}

/**
 * Plan-vs-Actual aggregated server-side via the `get_plan_vs_actual` RPC
 * (Phase 3).  Returns `{ categories, plannedIncome, actualIncome }`.  The
 * query key is keyed under `budget_items` so any budget mutation
 * invalidates it automatically through the bridge.
 */
export function usePlanVsActual(
  month,
  year,
  { enabled = true, asOf = null } = {},
) {
  return useQuery({
    queryKey: ["budget_items", "planVsActual", { month, year, asOf }],
    queryFn: () => getPlanVsActualOffline({ month, year, asOf }),
    enabled: enabled && month != null && year != null,
  });
}

// ── Recurring templates ───────────────────────────────────────────────────

/**
 * Distinct transaction years (earliest → currentYear+1) via the
 * `get_transaction_years` RPC.  Used by year-scoped pickers.
 */
export function useTransactionYears({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["transactions", "years"],
    queryFn: () => getTransactionYearsOffline(),
    enabled,
  });
}

// ── Email alert ingest (not Dexie-mirrored; online only) ─────────────────
//
// Keys start with "email_ingest"; writes invalidate that prefix explicitly.
// A server without the ingest tables fails fast instead of retrying.

const emailIngestRetry = (failureCount, error) =>
  !isEmailIngestUnavailable(error) && failureCount < 2;

export function useEmailIngestSettings({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["email_ingest", "settings"],
    queryFn: getEmailIngestSettings,
    retry: emailIngestRetry,
    enabled,
  });
}

export function useAlertCardMappings({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["email_ingest", "mappings"],
    queryFn: getAlertCardMappings,
    retry: emailIngestRetry,
    enabled,
  });
}

export function useBillLinks({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["email_ingest", "bill_links"],
    queryFn: getBillLinks,
    retry: emailIngestRetry,
    enabled,
  });
}

/** Biller accounts that sent a bill but are not linked to a recurring transaction. */
export function useUnlinkedBills({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["email_ingest", "unlinked_bills"],
    queryFn: getUnlinkedBills,
    retry: emailIngestRetry,
    enabled,
  });
}

/** `{ recent, waitingCount }` from the ingest log. */
export function useEmailIngestActivity({ enabled = true } = {}) {
  return useQuery({
    queryKey: ["email_ingest", "activity"],
    queryFn: () => getEmailIngestActivity(),
    retry: emailIngestRetry,
    enabled,
  });
}
