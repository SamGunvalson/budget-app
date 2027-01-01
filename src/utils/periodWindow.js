/**
 * Pure period rules for the Transactions page (no React, no services).
 *
 * Months are handled as a single integer (`year * 12 + month - 1`), so
 * stepping across a year boundary is plain addition.
 */
import { formatMonthYearLabel } from './helpers.js';
import { appendItemRows } from './transactionGrouping.js';

export const toMonthIndex = (month, year) => year * 12 + month - 1;

/** @returns {{ month: number, year: number }} month is 1-12 */
export const fromMonthIndex = (index) => ({ month: (index % 12) + 1, year: Math.floor(index / 12) });

/** Month index of a YYYY-MM-DD string. */
export const monthIndexOfDate = (date) => toMonthIndex(Number(date.slice(5, 7)), Number(date.slice(0, 4)));

export function monthIndexLabel(index) {
  const { month, year } = fromMonthIndex(index);
  return formatMonthYearLabel(month, year);
}

/** "January 2027", or "December 2026 – February 2027" for several months. */
export function monthSpanLabel(start, end) {
  return start === end ? monthIndexLabel(start) : `${monthIndexLabel(start)} – ${monthIndexLabel(end)}`;
}

/** The months a timeline opens with: the target month and one on each side. */
export const windowAround = (index) => ({ center: index, start: index - 1, end: index + 1 });

/** Month indexes from `start` to `end`, inclusive, oldest first. */
export const monthsInWindow = ({ start, end }) =>
  Array.from({ length: end - start + 1 }, (_, i) => start + i);

// A date input emits years such as 0002 and 0202 while the year is being typed.
const isCompleteDate = (date) => /^\d{4}-\d{2}-\d{2}$/.test(date || '') && Number(date.slice(0, 4)) >= 1900;

/**
 * Calendar years a date-range filter covers, oldest first, limited to the
 * years that can hold transactions. Null when no usable range is set.
 *
 * @param {string} dateStart - YYYY-MM-DD or ''
 * @param {string} dateEnd - YYYY-MM-DD or ''
 * @param {number[]} availableYears
 * @returns {number[] | null}
 */
export function dateRangeYears(dateStart, dateEnd, availableYears) {
  const hasStart = isCompleteDate(dateStart);
  const hasEnd = isCompleteDate(dateEnd);
  if (!hasStart && !hasEnd) return null;
  const first = Math.min(...availableYears);
  const last = Math.max(...availableYears);
  const clamp = (year) => Math.min(last, Math.max(first, year));
  const from = clamp(hasStart ? Number(dateStart.slice(0, 4)) : first);
  const to = clamp(hasEnd ? Number(dateEnd.slice(0, 4)) : last);
  return Array.from({ length: Math.max(1, to - from + 1) }, (_, i) => from + i);
}

/**
 * Apply an optimistic update across several cached periods. The updater sees
 * every loaded row; each resulting row is filed under the period that holds
 * its date, so changing a date moves the row between months. Periods that are
 * not loaded (data undefined) stay that way.
 *
 * @template T
 * @param {Array<{ data: T[] | undefined, contains: (date: string) => boolean }>} periods
 * @param {((rows: T[]) => T[]) | T[]} updater
 * @returns {Array<T[] | undefined>} new data per period; unchanged periods keep their array
 */
export function updateAcrossPeriods(periods, updater) {
  const rows = periods.flatMap((p) => p.data ?? []);
  const next = typeof updater === 'function' ? updater(rows) : updater;
  return periods.map(({ data, contains }) => {
    if (!data) return data;
    const own = next.filter((tx) => contains(tx.transaction_date));
    const same = own.length === data.length && own.every((tx, i) => tx === data[i]);
    return same ? data : own;
  });
}

const itemDate = (item) => (item.type === 'group' ? item.date : item.transaction.transaction_date);

/**
 * Visible rows of the multi-month timeline.
 *
 * Sorted by date, every month gets a heading, and today gets a day heading
 * even with nothing on it so the list can open there. Under another sort the
 * months are mixed, so there are no headings and the load rows sit at the end.
 *
 * @param {{
 *   items: Array,                 // groupTransactions() output in sort order
 *   expandedGroups?: Set<string>,
 *   months: Array<{ index: number, failed?: boolean }>, // oldest first
 *   edges: { older?: object, newer?: object },          // load rows, when more exists
 *   byDate: boolean,
 *   direction: 'asc' | 'desc',
 *   filtered: boolean,            // hide months (and today) without matches
 *   today: string,
 * }} input
 */
export function timelineRows({ items, expandedGroups, months, edges, byDate, direction, filtered, today }) {
  const edgeRows = (...names) =>
    names.filter((name) => edges[name]).map((name) => ({ rowType: 'edge', edge: name, ...edges[name] }));
  const rows = [];

  if (!byDate) {
    for (const m of months) if (m.failed) rows.push({ rowType: 'monthFailed', month: m.index });
    for (const item of items) appendItemRows(rows, item, expandedGroups);
    rows.push(...edgeRows('older', 'newer'));
    return rows;
  }

  const byMonth = new Map(months.map((m) => [m.index, []]));
  for (const item of items) byMonth.get(monthIndexOfDate(itemDate(item)))?.push(item);

  const descending = direction === 'desc';
  const isPastToday = (date) => (descending ? date < today : date > today);
  const todayMonth = monthIndexOfDate(today);

  rows.push(...edgeRows(descending ? 'newer' : 'older'));
  for (const { index, failed } of descending ? [...months].reverse() : months) {
    const monthItems = byMonth.get(index);
    if (filtered && !failed && monthItems.length === 0) continue;
    rows.push({ rowType: 'month', month: index });
    if (failed) {
      rows.push({ rowType: 'monthFailed', month: index });
      continue;
    }
    let needsToday = index === todayMonth && !filtered && !monthItems.some((item) => itemDate(item) === today);
    if (monthItems.length === 0 && !needsToday) rows.push({ rowType: 'monthEmpty', month: index });
    let previousDate;
    for (const item of monthItems) {
      const date = itemDate(item);
      if (needsToday && isPastToday(date)) {
        rows.push({ rowType: 'date', date: today, empty: true });
        needsToday = false;
      }
      if (date !== previousDate) rows.push({ rowType: 'date', date });
      previousDate = date;
      appendItemRows(rows, item, expandedGroups);
    }
    if (needsToday) rows.push({ rowType: 'date', date: today, empty: true });
  }
  rows.push(...edgeRows(descending ? 'older' : 'newer'));
  return rows;
}

/** Month index a list row belongs to, or null for rows without one. */
export function rowMonth(row) {
  if (row.month != null) return row.month;
  const date = row.date ?? row.group?.date ?? row.transaction?.transaction_date;
  return date ? monthIndexOfDate(date) : null;
}

/**
 * Row to scroll to for a month: today's heading in the current month,
 * otherwise the month's own heading. When filters hide it, the closest month.
 * @returns {number} row index, or -1 for an empty list
 */
export function timelineScrollIndex(rows, month, today) {
  if (month === monthIndexOfDate(today)) {
    const todayRow = rows.findIndex((row) => row.rowType === 'date' && row.date === today);
    if (todayRow >= 0) return todayRow;
  }
  let best = -1;
  let bestDistance = Infinity;
  rows.forEach((row, i) => {
    if (row.rowType !== 'month') return;
    const distance = Math.abs(row.month - month);
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  return best;
}

/**
 * The transaction nearest to today in a date-sorted list: the latest one dated
 * today or earlier, else the earliest upcoming one.
 * @returns {string | null} transaction id
 */
export function nearestToTodayId(transactions, today) {
  let past = null;
  let future = null;
  for (const tx of transactions) {
    const date = tx.transaction_date;
    if (date <= today) {
      if (!past || date > past.transaction_date) past = tx;
    } else if (!future || date < future.transaction_date) future = tx;
  }
  return (past ?? future)?.id ?? null;
}
