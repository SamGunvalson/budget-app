import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  dateRangeBounds,
  fromMonthIndex,
  isInBounds,
  monthIndexLabel,
  monthIndexOfDate,
  monthSpanLabel,
  monthsInWindow,
  nearestToTodayId,
  rowMonth,
  timelineRows,
  timelineScrollIndex,
  toMonthIndex,
  updateAcrossPeriods,
  windowAround,
} from '../src/utils/periodWindow.js';

const JAN = toMonthIndex(1, 2027);
const DEC = JAN - 1;
const tx = (id, date) => ({ id, transaction_date: date });
const item = (id, date) => ({ type: 'transaction', transaction: tx(id, date) });
/** Compact form of the rows, for readable assertions. */
const shape = (rows) => rows.map((r) => {
  if (r.rowType === 'month') return `# ${monthIndexLabel(r.month)}`;
  if (r.rowType === 'date') return r.empty ? `${r.date} (empty)` : r.date;
  if (r.rowType === 'edge') return `[${r.edge}]`;
  if (r.rowType === 'transaction') return r.transaction.id;
  return r.rowType;
});
const base = {
  months: [{ index: DEC }, { index: JAN }, { index: JAN + 1 }],
  edges: { older: {}, newer: {} },
  byDate: true,
  direction: 'desc',
  filtered: false,
  today: '2027-01-01',
};

test('month stepping crosses the year boundary', () => {
  assert.deepEqual(fromMonthIndex(JAN - 1), { month: 12, year: 2026 });
  assert.deepEqual(fromMonthIndex(toMonthIndex(12, 2026) + 1), { month: 1, year: 2027 });
  assert.equal(monthIndexOfDate('2026-12-31'), DEC);
  assert.deepEqual(monthsInWindow(windowAround(JAN)), [DEC, JAN, JAN + 1]);
  assert.equal(monthSpanLabel(DEC, JAN), 'December 2026 – January 2027');
  assert.equal(monthSpanLabel(JAN, JAN), 'January 2027');
});

test('a date range loads whole years, whatever years the picker offers', () => {
  assert.deepEqual(dateRangeBounds('2026-12-15', '2027-01-10'), { dateFrom: '2026-01-01', dateTo: '2027-12-31' });
  assert.deepEqual(dateRangeBounds('2035-01-01', '2035-01-31'), { dateFrom: '2035-01-01', dateTo: '2035-12-31' });
  assert.deepEqual(dateRangeBounds('2027-03-01', ''), { dateFrom: '2027-01-01', dateTo: null });
  assert.deepEqual(dateRangeBounds('', '2025-02-01'), { dateFrom: null, dateTo: '2025-12-31' });
});

test('no date range while empty or while the year is being typed', () => {
  assert.equal(dateRangeBounds('', ''), null);
  assert.equal(dateRangeBounds('0202-01-01', ''), null);
});

test('isInBounds includes both ends and honors open sides', () => {
  const year = { dateFrom: '2027-01-01', dateTo: '2027-12-31' };
  assert.deepEqual(['2026-12-31', '2027-01-01', '2027-12-31', '2028-01-01'].map((d) => isInBounds(d, year)),
    [false, true, true, false]);
  assert.equal(isInBounds('2040-01-01', { dateFrom: '2027-01-01', dateTo: null }), true);
  assert.equal(isInBounds('1990-01-01', { dateFrom: null, dateTo: '2027-12-31' }), true);
});

test('timeline rows head every month, and mark today when it has no transactions', () => {
  const rows = timelineRows({
    ...base,
    items: [item('planned', '2027-01-15'), item('nye', '2026-12-31')],
  });
  assert.deepEqual(shape(rows), [
    '[newer]',
    '# February 2027', 'monthEmpty',
    '# January 2027', '2027-01-15', 'planned', '2027-01-01 (empty)',
    '# December 2026', '2026-12-31', 'nye',
    '[older]',
  ]);
  assert.equal(shape(rows)[timelineScrollIndex(rows, JAN, base.today)], '2027-01-01 (empty)');
  assert.equal(shape(rows)[timelineScrollIndex(rows, DEC, base.today)], '# December 2026');
});

test('oldest-first flips the months and the load rows', () => {
  const rows = timelineRows({
    ...base,
    direction: 'asc',
    items: [item('nye', '2026-12-31'), item('today', '2027-01-01'), item('planned', '2027-01-15')],
  });
  assert.deepEqual(shape(rows), [
    '[older]',
    '# December 2026', '2026-12-31', 'nye',
    '# January 2027', '2027-01-01', 'today', '2027-01-15', 'planned',
    '# February 2027', 'monthEmpty',
    '[newer]',
  ]);
});

test('filters hide months without matches but never a failed month', () => {
  const rows = timelineRows({
    ...base,
    filtered: true,
    months: [{ index: DEC, failed: true }, { index: JAN }, { index: JAN + 1 }],
    items: [item('planned', '2027-02-03')],
  });
  assert.deepEqual(shape(rows), [
    '[newer]', '# February 2027', '2027-02-03', 'planned', '# December 2026', 'monthFailed', '[older]',
  ]);
  // January is filtered out: fall back to the closest month still listed.
  assert.ok(['# February 2027', '# December 2026'].includes(shape(rows)[timelineScrollIndex(rows, JAN, base.today)]));
});

test('another sort has no month headings and keeps the given order', () => {
  const rows = timelineRows({ ...base, byDate: false, items: [item('b', '2026-12-31'), item('a', '2027-01-15')] });
  assert.deepEqual(shape(rows), ['b', 'a', '[older]', '[newer]']);
  assert.equal(timelineScrollIndex(rows, JAN, base.today), -1);
});

test('rowMonth reads headings, days, rows and groups', () => {
  assert.equal(rowMonth({ rowType: 'month', month: DEC }), DEC);
  assert.equal(rowMonth({ rowType: 'date', date: '2026-12-02' }), DEC);
  assert.equal(rowMonth({ rowType: 'groupHeader', group: { date: '2027-01-02' } }), JAN);
  assert.equal(rowMonth({ rowType: 'edge', edge: 'older' }), null);
});

test('changing a date moves the row to its new month, leaving other periods alone', () => {
  const contains = (index) => (date) => monthIndexOfDate(date) === index;
  const feb = [tx('f', '2027-02-01')];
  const [dec, jan, sameFeb, unloaded] = updateAcrossPeriods(
    [
      { data: [tx('a', '2026-12-30'), tx('b', '2026-12-29')], contains: contains(DEC) },
      { data: [], contains: contains(JAN) },
      { data: feb, contains: contains(JAN + 1) },
      { data: undefined, contains: contains(JAN + 2) },
    ],
    (rows) => rows.map((t) => (t.id === 'a' ? tx('a', '2027-01-02') : t)),
  );
  assert.deepEqual(dec.map((t) => t.id), ['b']);
  assert.deepEqual(jan.map((t) => t.id), ['a']);
  assert.equal(sameFeb, feb);
  assert.equal(unloaded, undefined);
});

test('nearest to today does not depend on the sort direction', () => {
  const rows = [tx('old', '2026-12-01'), tx('recent', '2026-12-31'), tx('soon', '2027-01-05'), tx('later', '2027-02-01')];
  assert.equal(nearestToTodayId(rows, '2027-01-01'), 'recent');
  assert.equal(nearestToTodayId([...rows].reverse(), '2027-01-01'), 'recent');
  assert.equal(nearestToTodayId([rows[3], rows[2]], '2027-01-01'), 'soon');
  assert.equal(nearestToTodayId([], '2027-01-01'), null);
});
