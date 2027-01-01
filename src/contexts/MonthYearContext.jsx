import { useCallback, useMemo, useRef, useState } from 'react';
import { getCurrentMonthYear } from '../utils/helpers';
import { MonthYearContext } from './monthYearContextValue';

/**
 * Provides `month`, `year`, `setMonthYear` and `resetIfNewMonth` to the app.
 *
 * The selection is shared by every page for the current visit. It is kept in
 * memory only, so launching or reloading the app starts on the current month.
 */
export function MonthYearProvider({ children }) {
  const [selected, setSelected] = useState(getCurrentMonthYear);
  // The calendar month in which the selection was made.
  const selectedDuringRef = useRef(getCurrentMonthYear());

  const setMonthYear = useCallback((month, year) => {
    selectedDuringRef.current = getCurrentMonthYear();
    setSelected({ month, year });
  }, []);

  /**
   * Move to the current month when the calendar has rolled over since the
   * selection was made (e.g. an app left open since December).
   * @returns {{ month: number, year: number } | null} the new month, or null if unchanged
   */
  const resetIfNewMonth = useCallback(() => {
    const now = getCurrentMonthYear();
    const then = selectedDuringRef.current;
    if (now.month === then.month && now.year === then.year) return null;
    selectedDuringRef.current = now;
    setSelected(now);
    return now;
  }, []);

  const value = useMemo(
    () => ({ ...selected, setMonthYear, resetIfNewMonth }),
    [selected, setMonthYear, resetIfNewMonth],
  );

  return <MonthYearContext.Provider value={value}>{children}</MonthYearContext.Provider>;
}
