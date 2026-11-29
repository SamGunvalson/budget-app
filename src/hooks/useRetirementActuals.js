import { useMemo } from 'react';
import { useAccountBalances } from './queries';
import useReportData from './useReportData';
import { getTodayString } from '../utils/helpers';
import { isQueryUnavailable } from '../utils/queryState';
import { monthRange, periodSummary, shiftMonth } from '../utils/reportAggregations';

/** Account types that count as invested money by default. */
export const INVESTED_TYPES = new Set(['retirement', 'brokerage']);
/** Account types the user may opt in to the portfolio. */
export const PORTFOLIO_TYPES = new Set(['retirement', 'brokerage', 'savings']);

/**
 * The user's real numbers that seed the retirement plan:
 *  - portfolio: today's balance of the included accounts (`accountIds`, or
 *    every open retirement/brokerage account when null);
 *  - spending / savings / income: the last 12 complete months of settled
 *    transactions, annualized from the months that have any activity, so a
 *    short history isn't read as low spending.
 *
 * Reads go through the offline-capable hooks. `failed` is the first query
 * with no usable data (show DataUnavailable rather than zeros).
 */
export default function useRetirementActuals(accountIds) {
  const today = getTodayString();
  const end = shiftMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)), -1);
  const keys = useMemo(() => monthRange(end.year, end.month, 12), [end.year, end.month]);
  const keyLists = useMemo(() => [keys], [keys]);

  const balancesQuery = useAccountBalances();
  const report = useReportData({ year: end.year, keyLists, asOf: today });

  const candidates = useMemo(
    () =>
      (balancesQuery.data ?? []).filter(
        (a) => PORTFOLIO_TYPES.has(a.type) && !a.closed_at && a.is_active !== false,
      ),
    [balancesQuery.data],
  );

  return useMemo(() => {
    const included = candidates.filter((a) => (accountIds ? accountIds.includes(a.id) : INVESTED_TYPES.has(a.type)));
    const portfolio = included.reduce((sum, a) => sum + Math.max(0, a.balance), 0);

    const { byType, transferSavings } = report.matrix;
    const active = keys.filter(
      (k) => ['income', 'needs', 'wants', 'savings', 'other'].some((t) => byType[t]?.[k]) || transferSavings[k],
    );
    const summary = periodSummary(report.matrix, keys);
    const scale = active.length ? 12 / active.length : 0;
    const annual = (v) => Math.round(v * scale);

    return {
      candidates,
      included: included.map((a) => ({ id: a.id, type: a.type, balance: Math.max(0, a.balance) })),
      portfolio,
      spending: annual(summary.spending),
      savings: annual(summary.saved),
      income: annual(summary.income),
      savingsRate: summary.savingsRate,
      monthsOfData: active.length,
      isLoading: balancesQuery.isLoading || report.isLoading,
      failed: isQueryUnavailable(balancesQuery) ? balancesQuery : report.failed,
    };
  }, [candidates, accountIds, report.matrix, report.isLoading, report.failed, keys, balancesQuery]);
}
