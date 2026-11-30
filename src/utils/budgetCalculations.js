
// ── Default thresholds (user-configurable via Settings) ──
export const BUDGET_UNDER_BUDGET_THRESHOLD = 80; // percent
export const BUDGET_WARNING_THRESHOLD = 100; // percent
export const BUDGET_DANGER_THRESHOLD = 110; // percent

/** Convenient object form of the defaults. */
export const DEFAULT_THRESHOLDS = {
  underBudget: BUDGET_UNDER_BUDGET_THRESHOLD,
  warning: BUDGET_WARNING_THRESHOLD,
  danger: BUDGET_DANGER_THRESHOLD,
};

/**
 * Calculate percent of budget used.
 * @param {number} actual  - Amount spent (cents)
 * @param {number} planned - Budgeted amount (cents)
 * @returns {number} Percentage (0-Infinity). Returns 0 when both are 0.
 */
export function percentUsed(actual, planned) {
  if (planned <= 0) return actual > 0 ? Infinity : 0;
  return (actual / planned) * 100;
}

/**
 * Determine alert level based on percent used.
 * Accepts optional custom thresholds; falls back to defaults.
 * @param {number} pct - Percent used (from percentUsed())
 * @param {{ underBudget?: number, warning?: number, danger?: number }} [thresholds]
 * @returns {'danger' | 'warning' | 'success' | 'underBudget'} Alert level
 */
export function alertLevel(pct, thresholds) {
  const dangerAt = thresholds?.danger ?? BUDGET_DANGER_THRESHOLD;
  const warningAt = thresholds?.warning ?? BUDGET_WARNING_THRESHOLD;
  const underBudgetAt = thresholds?.underBudget ?? BUDGET_UNDER_BUDGET_THRESHOLD;
  if (pct >= dangerAt) return 'danger';
  if (pct >= warningAt) return 'warning';
  if (pct < underBudgetAt) return 'underBudget';
  return 'success';
}

/**
 * Month summary for the Budgets page from a plan-vs-actual result.
 * Uses every signed expense row (uncategorized spending, categories outside the
 * saved plan, and net refunds all count) and the result's income total.
 *
 * @param {{ categories?: Array<{ categoryId: string, categoryType: string, actual: number }>, actualIncome?: number } | null} actuals
 * @param {{ plannedSpending: number, listedCategoryIds?: Set<string> }} opts  plannedSpending in cents
 * @returns {{ spent: number, received: number, left: number, usedPct: number, outsidePlan: number }}
 */
export function monthSpendingSummary(actuals, { plannedSpending, listedCategoryIds = new Set() }) {
  const expenseRows = (actuals?.categories ?? []).filter((c) => c.categoryType !== 'income');
  const spent = expenseRows.reduce((sum, c) => sum + c.actual, 0);
  const outsidePlan = expenseRows
    .filter((c) => !listedCategoryIds.has(c.categoryId))
    .reduce((sum, c) => sum + c.actual, 0);
  return {
    spent,
    received: actuals?.actualIncome ?? 0,
    left: plannedSpending - spent,
    usedPct: plannedSpending > 0 ? Math.round((spent / plannedSpending) * 100) : 0,
    outsidePlan,
  };
}
