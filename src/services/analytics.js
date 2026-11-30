
/**
 * Compute summary statistics from monthly aggregated data.
 *
 * @param {Array<{ label: string, spent: number }>} monthlyData
 * @returns {{ average: number, highest: { label: string, spent: number }, lowest: { label: string, spent: number }, total: number, monthCount: number }}
 *   All monetary values in cents.
 */
export function computeTrendSummary(monthlyData) {
  if (!monthlyData || monthlyData.length === 0) {
    return { average: 0, highest: null, lowest: null, total: 0, monthCount: 0 };
  }

  let total = 0;
  let highest = monthlyData[0];
  let lowest = monthlyData[0];

  for (const m of monthlyData) {
    total += m.spent;
    if (m.spent > highest.spent) highest = m;
    if (m.spent < lowest.spent) lowest = m;
  }

  return {
    average: Math.round(total / monthlyData.length),
    highest,
    lowest,
    total,
    monthCount: monthlyData.length,
  };
}
