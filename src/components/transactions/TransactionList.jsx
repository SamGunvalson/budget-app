import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { useVirtualizer, useWindowVirtualizer } from '@tanstack/react-virtual';
import TransactionItem from './TransactionItem';
import TransactionGroupHeader from './TransactionGroupHeader';
import { transactionListRows } from '../../utils/transactionGrouping';
import { SCROLL_TO_TOP_EVENT } from '../../utils/scrollToTop';
import { monthIndexLabel, rowMonth, timelineRows, timelineScrollIndex } from '../../utils/periodWindow';
import { getTodayString } from '../../utils/helpers';
import { buttonClasses } from '../../utils/buttonClasses';
import useLayoutMode from '../../hooks/useLayoutMode';
import EmptyState from '../common/EmptyState';

const SORT_COLUMNS = [
  { key: 'transaction_date', label: 'Date', align: 'left' },
  { key: 'account', label: 'Account', align: 'left' },
  { key: 'payee', label: 'Payee', align: 'left' },
  { key: 'category', label: 'Category', align: 'left' },
  { key: 'description', label: 'Description', align: 'left' },
  { key: 'amount', label: 'Amount', align: 'right' },
];

const MOBILE_SORT_COLUMNS = [
  { key: 'payee', label: 'Payee', align: 'left' },
  { key: 'amount', label: 'Amount', align: 'right' },
];

/** "Today · Nov 26", "Yesterday · Nov 25", else "Mon, Nov 24" (local dates). */
function dayLabel(dateStr) {
  const today = getTodayString();
  const d = new Date(dateStr + 'T00:00:00');
  const short = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  if (dateStr === today) return `Today · ${short}`;
  const y = new Date(today + 'T00:00:00');
  y.setDate(y.getDate() - 1);
  const yesterday = `${y.getFullYear()}-${String(y.getMonth() + 1).padStart(2, '0')}-${String(y.getDate()).padStart(2, '0')}`;
  if (dateStr === yesterday) return `Yesterday · ${short}`;
  const sameYear = String(d.getFullYear()) === today.slice(0, 4);
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

function SortArrow({ direction }) {
  if (!direction) return null;
  return (
    <svg
      className={`ml-1 inline h-3 w-3 transition-transform ${direction === 'asc' ? 'rotate-180' : ''}`}
      fill="none"
      viewBox="0 0 24 24"
      strokeWidth={2.5}
      stroke="currentColor"
    >
      <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
    </svg>
  );
}

/** Stable virtualizer key per row, so measurements follow rows when months load. */
function rowKey(row) {
  switch (row.rowType) {
    case 'date': return row.date;
    case 'month':
    case 'monthEmpty':
    case 'monthFailed': return `${row.rowType}:${row.month}`;
    case 'edge': return `edge:${row.edge}`;
    default: return row.group?.groupKey ?? row.transaction.id;
  }
}

const ROW_ESTIMATES = { date: 35, month: 53, monthEmpty: 45, monthFailed: 63, edge: 63 };

/** Loads the neighboring month: by button, or by itself when scrolled near (`auto`). */
function EdgeRow({ row, onLoad }) {
  const { edge, auto, loading, label } = row;
  useEffect(() => {
    if (auto && !loading) onLoad(edge);
  }, [auto, loading, edge, label, onLoad]);
  return (
    <button
      type="button"
      onClick={() => onLoad(edge)}
      disabled={loading}
      className={buttonClasses({ variant: 'secondary', size: 'sm' })}
    >
      {loading ? `Loading ${label}…` : `Show ${label}`}
    </button>
  );
}

/**
 * TransactionList — virtual-scrolled table with sortable headers and checkboxes.
 *
 * Props:
 *  - transactions: filtered & sorted Array
 *  - onEdit, onDelete: row actions
 *  - sortColumn, sortDirection, onSort(column): sorting
 *  - selectedIds: Set<string>
 *  - onToggleSelect(id), onSelectAll(): checkbox handlers
 *  - onClearSelection(): clears the selection (compact "Done" button)
 *  - pendingEdits: Map<id, {field: value}>
 *  - onCellEdit(id, field, value): inline edit handler
 *  - categories: all categories (for inline dropdown)
 *  - timeline: multi-month mode, or null. { months, edges, filtered, today,
 *      scrollMonth, onLoad(edge), onRetryMonth(monthIndex),
 *      onVisibleMonthChange(monthIndex) }; see utils/periodWindow#timelineRows.
 *      With it, a changed scrollKey scrolls to scrollMonth (once that month
 *      has loaded, unless the user scrolls first), and the row at the
 *      top of the view stays put when rows are added above it.
 *  - emptyMessage: string
 */
export default function TransactionList({
  transactions,
  groupedItems,
  expandedGroups,
  onToggleGroupExpand,
  onEdit,
  onDelete,
  sortColumn,
  sortDirection,
  onSort,
  selectedIds,
  onToggleSelect,
  onSelectAll,
  onClearSelection,
  pendingEdits,
  onCellEdit,
  categories,
  accounts,
  emptyMessage,
  onConfirm,
  onMarkReviewed,
  onSkip,
  onRecalculate,
  onSplit,
  splitTransactionIds,
  onConfirmAll,
  onSkipAll,
  onEditAll,
  onDeleteAll,
  scrollKey,
  scrollToTransactionId = null,
  timeline = null,
  // false: always scroll inside the list's own box, even in the mobile
  // layout. Lists inside a modal/sheet need this: the window doesn't scroll
  // there, so page-scroll virtualization would never render lower rows.
  pageScroll = true,
}) {
  const parentRef = useRef(null);
  const [isCompact, setIsCompact] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [scrollMargin, setScrollMargin] = useState(0);
  // Height covered by the sticky bars in mobile layout.
  const [stickyInset, setStickyInset] = useState(80);
  const headRef = useRef(null);
  const [headHeight, setHeadHeight] = useState(0);
  // In mobile layout the page scrolls (no nested scroll box under the tab bar).
  const layoutMode = useLayoutMode();
  const windowScroll = pageScroll && layoutMode === 'mobile';
  // Day headers whenever the list is sorted by date, on both layouts.
  const groupByDate = sortColumn === 'transaction_date';
  // Flatten grouped items into virtual rows: group headers, child rows, and standalone transactions
  const flatRows = useMemo(
    () => timeline
      ? timelineRows({
          items: groupedItems,
          expandedGroups,
          months: timeline.months,
          edges: timeline.edges,
          filtered: timeline.filtered,
          today: timeline.today,
          byDate: groupByDate,
          direction: sortDirection,
        })
      : transactionListRows(transactions, groupedItems, expandedGroups, groupByDate),
    [timeline, transactions, groupedItems, expandedGroups, groupByDate, sortDirection],
  );
  // An unfiltered timeline keeps its month headings even without transactions.
  const hasRows = transactions.length > 0 ||
    (timeline != null && (!timeline.filtered || timeline.months.some((m) => m.failed)));

  useLayoutEffect(() => {
    const list = parentRef.current;
    if (!list) return;
    const measure = () => {
      setIsCompact(list.clientWidth < 900);
      setHeadHeight(headRef.current?.offsetHeight ?? 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [hasRows]);
  // Compact rows hide checkboxes until the user starts selecting.
  const showCheckbox = !isCompact || selecting || selectedIds.size > 0;

  // Window virtualizer needs the list's offset from the top of the document.
  useLayoutEffect(() => {
    const list = parentRef.current;
    if (!windowScroll || !list) return;
    const measure = () => {
      setScrollMargin(list.getBoundingClientRect().top + window.scrollY);
      const bar = document.querySelector('[data-period-bar]');
      if (bar) setStickyInset(parseFloat(getComputedStyle(bar).top) + bar.offsetHeight);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => observer.disconnect();
  }, [windowScroll, hasRows]);

  const getItemKey = useCallback((index) => rowKey(flatRows[index]), [flatRows]);

  const estimateSize = (index) => ROW_ESTIMATES[flatRows[index].rowType] ?? (isCompact ? 60 : 52);
  // Covered space above a row at the top of the view. Row offsets exclude the
  // table head: in the list's own box the sticky head makes up for that.
  const topInset = windowScroll ? stickyInset - headHeight : 0;
  // TanStack Virtual returns mutable instances React Compiler can't memoize; the
  // compiler isn't enabled here, and if it is, it should just skip this component.
  // eslint-disable-next-line react-hooks/incompatible-library
  const elementVirtualizer = useVirtualizer({
    count: flatRows.length,
    getScrollElement: () => parentRef.current,
    getItemKey,
    estimateSize,
    // Row offsets start below the table head, which is itself sticky here.
    scrollPaddingStart: 0,
    overscan: 10,
    enabled: !windowScroll,
  });
  const windowVirtualizer = useWindowVirtualizer({
    count: flatRows.length,
    getItemKey,
    estimateSize,
    scrollMargin,
    // Clear the sticky top bar when scrolling a row into view.
    scrollPaddingStart: topInset,
    overscan: 10,
    enabled: windowScroll,
  });
  const virtualizer = windowScroll ? windowVirtualizer : elementVirtualizer;
  const margin = windowScroll ? scrollMargin : 0;

  const virtualItems = virtualizer.getVirtualItems();
  const scrollPosition = () =>
    windowScroll ? window.scrollY : parentRef.current?.scrollTop ?? 0;

  // A jump picks the month itself (it may not reach the top of the view near
  // the end of the list), and filtering or opening a panel also moves the
  // list. Report months only for scrolling the user does.
  const userScrolledRef = useRef(false);
  const isTimeline = timeline != null;
  useEffect(() => {
    if (!isTimeline) return undefined;
    const target = windowScroll ? window : parentRef.current;
    if (!target) return undefined;
    const mark = () => { userScrolledRef.current = true; };
    const onKeyDown = (e) => {
      const scrolls = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key);
      if (scrolls && !e.target.closest?.('input, select, textarea, button')) mark();
    };
    // A press on the scroller itself is its scrollbar; any other press ends
    // the scroll until the next gesture.
    const onPointerDown = (e) => {
      userScrolledRef.current = e.target === (windowScroll ? document.documentElement : target);
    };
    target.addEventListener('wheel', mark, { passive: true });
    target.addEventListener('touchmove', mark, { passive: true });
    target.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener(SCROLL_TO_TOP_EVENT, mark);
    return () => {
      target.removeEventListener('wheel', mark);
      target.removeEventListener('touchmove', mark);
      target.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener(SCROLL_TO_TOP_EVENT, mark);
    };
  }, [isTimeline, windowScroll, hasRows]);

  // Scroll to today (or the requested month) whenever a new period is shown.
  // A month that is still loading has no rows to scroll to, so the request
  // stays pending until it loads or fails, or the user scrolls elsewhere.
  const requestedKeyRef = useRef(null);
  const shownKeyRef = useRef(null); // last request that was carried out or dropped
  const awaitingMonth = isTimeline && !timeline.months.some((m) => m.index === timeline.scrollMonth);
  useEffect(() => {
    if (!scrollKey || shownKeyRef.current === scrollKey) return undefined;
    if (requestedKeyRef.current !== scrollKey) {
      requestedKeyRef.current = scrollKey;
      userScrolledRef.current = false;
    } else if (userScrolledRef.current) {
      shownKeyRef.current = scrollKey;
      return undefined;
    }
    if (awaitingMonth) return undefined;
    const isFirst = shownKeyRef.current == null;
    let target;
    if (timeline) {
      target = timelineScrollIndex(flatRows, timeline.scrollMonth, timeline.today);
    } else {
      const idx = scrollToTransactionId == null ? -1 : flatRows.findIndex((row) =>
        row.transaction?.id === scrollToTransactionId || row.group?.children.some((tx) => tx.id === scrollToTransactionId)
      );
      target = flatRows[idx - 1]?.rowType === 'date' ? idx - 1 : idx;
    }
    // With page scrolling, leave the header in view when the row is already near the top.
    const nearTop = windowScroll && (!timeline || isFirst) && window.scrollY === 0 &&
      target * 52 < window.innerHeight * 0.5;
    if (target < 0 || nearTop) {
      shownKeyRef.current = scrollKey;
      return undefined;
    }
    const frame = requestAnimationFrame(() => {
      shownKeyRef.current = scrollKey;
      virtualizer.scrollToIndex(target, { align: 'start' });
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrollKey, awaitingMonth]);

  // Timeline: hold the top visible row in place when rows above it change
  // (a newer month loaded, or a refresh added rows). A new sort, filter or
  // jump is meant to move the list, so those skip it.
  const orderKey = `${scrollKey}|${sortColumn}|${sortDirection}|${timeline?.filtered}`;
  const renderedRef = useRef({ rows: null, order: null, items: [] });
  useLayoutEffect(() => {
    const previous = renderedRef.current;
    renderedRef.current = { rows: flatRows, order: orderKey, items: virtualItems };
    if (!isTimeline || previous.rows === null || previous.rows === flatRows || previous.order !== orderKey) return;
    const position = scrollPosition();
    if (windowScroll && position === 0) return;
    const indexByKey = new Map(flatRows.map((row, i) => [rowKey(row), i]));
    // Edge rows are skipped: they stay at the end while months load beside them.
    const anchor = previous.items.find((item) =>
      item.end > position + topInset && !String(item.key).startsWith('edge:') && indexByKey.has(item.key));
    if (!anchor) return;
    const start = virtualizer.measurementsCache[indexByKey.get(anchor.key)]?.start;
    if (start == null || start === anchor.start) return;
    virtualizer.scrollToOffset(position + start - anchor.start);
  });

  const onVisibleMonthChange = timeline?.onVisibleMonthChange;
  useEffect(() => {
    if (!onVisibleMonthChange || !groupByDate || !userScrolledRef.current) return;
    // A few pixels of the row above can show after a jump; ignore them.
    const position = scrollPosition() + topInset + 8;
    for (const item of virtualItems) {
      if (item.end <= position) continue;
      const month = flatRows[item.index] ? rowMonth(flatRows[item.index]) : null;
      if (month == null) continue;
      onVisibleMonthChange(month);
      return;
    }
  });

  const allSelected = transactions.length > 0 && selectedIds.size === transactions.length;
  const someSelected = selectedIds.size > 0 && !allSelected;
  const activeColumns = isCompact ? MOBILE_SORT_COLUMNS : SORT_COLUMNS;
  const columnCount = (isCompact ? 3 : 7) + (showCheckbox ? 1 : 0);

  const loadEdges = timeline
    ? ['newer', 'older'].filter((edge) => timeline.edges[edge])
    : [];

  if (!hasRows) {
    return (
      <div className="rounded-2xl border border-stone-200/60 bg-white shadow-sm dark:border-stone-700 dark:bg-stone-800">
        <EmptyState
          icon={(
            <svg fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h3.75M9 15h3.75M9 18h3.75m3 .75H18a2.25 2.25 0 002.25-2.25V6.108c0-1.135-.845-2.098-1.976-2.192a48.424 48.424 0 00-1.123-.08m-5.801 0c-.065.21-.1.433-.1.664 0 .414.336.75.75.75h4.5a.75.75 0 00.75-.75 2.25 2.25 0 00-.1-.664m-5.8 0A2.251 2.251 0 0113.5 2.25H15c1.012 0 1.867.668 2.15 1.586m-5.8 0c-.376.023-.75.05-1.124.08C9.095 4.01 8.25 4.973 8.25 6.108V8.25m0 0H4.875c-.621 0-1.125.504-1.125 1.125v11.25c0 .621.504 1.125 1.125 1.125h9.75c.621 0 1.125-.504 1.125-1.125V9.375c0-.621-.504-1.125-1.125-1.125H8.25z" />
            </svg>
          )}
          title={emptyMessage || 'No transactions found.'}
          hint="Try adjusting your filters or add a new transaction."
        />
        {loadEdges.length > 0 && (
          <div className="flex flex-wrap justify-center gap-3 px-4 pb-8">
            {loadEdges.map((edge) => (
              <EdgeRow key={edge} row={{ ...timeline.edges[edge], edge }} onLoad={timeline.onLoad} />
            ))}
          </div>
        )}
      </div>
    );
  }

  const paddingTop = virtualItems.length > 0 ? (virtualItems[0].start ?? margin) - margin : 0;
  const paddingBottom =
    virtualItems.length > 0
      ? virtualizer.getTotalSize() - ((virtualItems.at(-1).end ?? margin) - margin)
      : 0;

  return (
    <>
      <div
        ref={parentRef}
        className="max-h-[70vh] overflow-y-auto overflow-x-hidden sm:overflow-x-auto rounded-2xl border border-stone-200/60 bg-white shadow-md shadow-stone-200/30 dark:border-stone-700 dark:bg-stone-800 dark:shadow-none mobile:max-h-none mobile:overflow-clip"
      >
        <table className="w-full table-fixed text-sm">
          <colgroup>
            {isCompact ? (
              <>
                {showCheckbox && <col className="w-9" />}
                <col />
                <col className="w-24 sm:w-28" />
                <col className="w-14" />
              </>
            ) : (
              <>
                <col style={{ width: '40px' }} />
                <col style={{ width: '110px' }} />
                <col style={{ width: '140px' }} />
                <col style={{ width: '130px' }} />
                <col style={{ width: '160px' }} />
                <col />
                <col style={{ width: '110px' }} />
                <col style={{ width: '48px' }} />
              </>
            )}
          </colgroup>

          <thead ref={headRef} className="sticky top-0 z-10 border-b border-stone-200 bg-white dark:border-stone-700 dark:bg-stone-800 mobile:static">
            <tr>
              {showCheckbox && (
                <th className={isCompact ? 'py-2.5 pl-3 pr-0' : 'px-2 py-3'}>
                  <input
                    type="checkbox"
                    aria-label="Select all visible transactions"
                    checked={allSelected}
                    ref={(el) => { if (el) el.indeterminate = someSelected; }}
                    onChange={onSelectAll}
                    className="h-4 w-4 rounded border-stone-300 text-amber-500 focus:ring-2 focus:ring-amber-500 focus:ring-offset-0"
                  />
                </th>
              )}
              {activeColumns.map((col) => (
                <th
                  key={col.key}
                  className={`cursor-pointer select-none font-semibold text-stone-600 transition-colors hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-200 ${
                    isCompact ? 'px-3 py-2.5 text-xs uppercase tracking-wide' : 'px-4 py-3'
                  } ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                >
                  {isCompact && col.key === 'payee' && (
                    <button type="button" onClick={() => onSort('transaction_date')} className="mr-3 py-1" aria-label="Sort by date">
                      Date{groupByDate && <SortArrow direction={sortDirection} />}
                    </button>
                  )}
                  <button type="button" onClick={() => onSort(col.key)} className="py-1" aria-label={`Sort by ${col.label.toLowerCase()}`}>
                    {col.label}
                    {sortColumn === col.key && <SortArrow direction={sortDirection} />}
                  </button>
                </th>
              ))}
              <th className={`${isCompact ? 'py-2.5 pl-0 pr-3' : 'px-4 py-3'} text-right font-semibold text-stone-600 dark:text-stone-400`}>
                {isCompact ? (
                  <button
                    type="button"
                    onClick={() => {
                      if (showCheckbox) {
                        // Done: leave selection mode and drop any checked rows,
                        // otherwise a nonempty selection keeps checkboxes shown.
                        setSelecting(false);
                        if (selectedIds.size > 0) onClearSelection?.();
                      } else {
                        setSelecting(true);
                      }
                    }}
                    aria-pressed={showCheckbox}
                    className="rounded-md py-1 text-xs font-semibold normal-case tracking-normal whitespace-nowrap text-amber-800 dark:text-amber-400"
                  >
                    {showCheckbox ? 'Done' : 'Select'}
                  </button>
                ) : (
                  <span className="sr-only">Actions</span>
                )}
              </th>
            </tr>
          </thead>

          <tbody>
            {paddingTop > 0 && (
              <tr><td colSpan={columnCount} style={{ height: paddingTop, padding: 0 }} /></tr>
            )}
            {virtualItems.map((virtualRow) => {
              const row = flatRows[virtualRow.index];

              if (row.rowType === 'month') {
                return (
                  <tr key={virtualRow.key} ref={virtualizer.measureElement} data-index={virtualRow.index}>
                    <td colSpan={columnCount} className="border-b border-stone-200/60 px-3 pb-2 pt-4 dark:border-stone-700">
                      <h2 className="font-display text-lg font-medium text-stone-900 dark:text-stone-100">{monthIndexLabel(row.month)}</h2>
                    </td>
                  </tr>
                );
              }
              if (row.rowType === 'monthEmpty' || row.rowType === 'monthFailed' || row.rowType === 'edge') {
                return (
                  <tr key={virtualRow.key} ref={virtualizer.measureElement} data-index={virtualRow.index}>
                    <td colSpan={columnCount} className={`border-b border-stone-200/60 px-3 py-3 text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400 ${row.rowType === 'edge' ? 'text-center' : ''}`}>
                      {row.rowType === 'edge' && <EdgeRow row={row} onLoad={timeline.onLoad} />}
                      {row.rowType === 'monthEmpty' && 'No transactions this month.'}
                      {row.rowType === 'monthFailed' && (
                        <span className="flex flex-wrap items-center gap-3">
                          Couldn&apos;t load {monthIndexLabel(row.month)}.
                          <button type="button" onClick={() => timeline.onRetryMonth(row.month)} className={buttonClasses({ variant: 'secondary', size: 'sm' })}>
                            Try again
                          </button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              }
              if (row.rowType === 'date') {
                return (
                  <tr key={row.date} ref={virtualizer.measureElement} data-index={virtualRow.index}>
                    <td colSpan={columnCount} className="border-b border-stone-200/60 bg-stone-50 px-3 pb-1.5 pt-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-500 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-400">
                      <time dateTime={row.date}>{dayLabel(row.date)}</time>
                      {row.empty && <span className="ml-2 font-normal normal-case tracking-normal">No transactions</span>}
                    </td>
                  </tr>
                );
              }
              if (row.rowType === 'groupHeader') {
                const { group } = row;
                const isExpanded = expandedGroups?.has(group.groupKey);
                // Check group selection state
                const allChildIds = group.children.map((c) => c.id);
                const selectedCount = allChildIds.filter((id) => selectedIds.has(id)).length;
                const groupAllSelected = selectedCount === allChildIds.length;
                const groupSomeSelected = selectedCount > 0 && !groupAllSelected;

                return (
                  <TransactionGroupHeader
                    key={group.groupKey}
                    ref={virtualizer.measureElement}
                    data-index={virtualRow.index}
                    group={group}
                    isExpanded={isExpanded}
                    onToggleExpand={() => onToggleGroupExpand(group.groupKey)}
                    isCompact={isCompact}
                    showCheckbox={showCheckbox}
                    showRowDate={!groupByDate}
                    isSelected={groupAllSelected}
                    isIndeterminate={groupSomeSelected}
                    onToggleSelect={() => {
                      for (const id of allChildIds) {
                        if (groupAllSelected) {
                          if (selectedIds.has(id)) onToggleSelect(id);
                        } else {
                          if (!selectedIds.has(id)) onToggleSelect(id);
                        }
                      }
                    }}
                    splitTransactionIds={splitTransactionIds}
                    onConfirmAll={onConfirmAll}
                    onSkipAll={onSkipAll}
                    onEditAll={onEditAll}
                    onDeleteAll={onDeleteAll}
                  />
                );
              }

              const tx = row.transaction;
              const edits = pendingEdits.get(tx.id) || null;
              const isChild = row.rowType === 'groupChild';
              return (
                <TransactionItem
                  key={tx.id}
                  ref={virtualizer.measureElement}
                  data-index={virtualRow.index}
                  transaction={tx}
                  onEdit={onEdit}
                  onDelete={onDelete}
                  isSelected={selectedIds.has(tx.id)}
                  onToggleSelect={onToggleSelect}
                  pendingEdits={edits}
                  onCellEdit={onCellEdit}
                  categories={categories}
                  accounts={accounts}
                  onConfirm={onConfirm}
                  onMarkReviewed={onMarkReviewed}
                  onSkip={onSkip}
                  onRecalculate={onRecalculate}
                  onSplit={onSplit}
                  splitTransactionIds={splitTransactionIds}
                  isCompact={isCompact}
                  showCheckbox={showCheckbox}
                  showRowDate={!groupByDate}
                  isGroupChild={isChild}
                />
              );
            })}
            {paddingBottom > 0 && (
              <tr><td colSpan={columnCount} style={{ height: paddingBottom, padding: 0 }} /></tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
