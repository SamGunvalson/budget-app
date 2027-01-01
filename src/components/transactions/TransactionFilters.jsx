import { useState, useEffect, useRef } from 'react';
import { categoryLabel } from '../../utils/categoryArchive';
import { maskAccountName } from '../../utils/helpers';
import PeriodStepper from './PeriodStepper';
import useStuck from '../../hooks/useStuck';
import { scrollToTop } from '../../utils/scrollToTop';
import useSessionState from '../../hooks/useSessionState';
import { filtersWithSearchText } from '../../utils/transactionFormRules';
import { fromMonthIndex } from '../../utils/periodWindow';
import { yearOptionsWithSelected } from '../../utils/reportRules';
import useLayoutMode from '../../hooks/useLayoutMode';
import { buttonClasses } from '../../utils/buttonClasses';

const VIEW_MODES = [
  { value: 'timeline', label: 'Timeline' },
  { value: 'monthly', label: 'Month' },
  { value: 'yearly', label: 'Year' },
];

const TYPE_OPTIONS = [
  { label: 'All', value: 'all' },
  { label: 'Income', value: 'income' },
  { label: 'Expenses', value: 'expense' },
  { label: 'Transfers', value: 'transfer' },
];

const STATUS_OPTIONS = [
  { label: 'All', value: 'all' },
  { label: 'Posted', value: 'posted' },
  { label: 'Pending', value: 'pending' },
  { label: 'Projected', value: 'projected' },
];

/**
 * TransactionFilters — rich filter bar for the transactions table.
 *
 * Props:
 *  - categories: Array of category objects
 *  - filters: { searchText, categoryId, type, amountExact, dateStart, dateEnd }
 *  - onFiltersChange(filters): update filter state
 *  - viewMode: 'timeline' | 'monthly' | 'yearly'; onViewModeChange(mode)
 *  - monthIndex: selected month (see utils/periodWindow)
 *  - years: years that can hold transactions
 *  - onPeriodChange(monthIndex), onToday(): period navigation
 *  - dateRangeActive: a date range is set, so it replaces the period
 *  - scopeLabel: the period the results cover
 *  - resultCount: number of filtered results to display, or null while the list is not shown
 *  - unavailable: the list failed to load, so there is no count to wait for
 *
 * Renders sibling elements, not one wrapper: in mobile layout the period row
 * is sticky and needs the page content as its containing block.
 */
export default function TransactionFilters({
  categories,
  accounts,
  filters,
  onFiltersChange,
  viewMode,
  onViewModeChange,
  monthIndex,
  years: availableYears,
  onPeriodChange,
  onToday,
  dateRangeActive,
  scopeLabel,
  resultCount,
  unavailable = false,
}) {
  const [localSearch, setLocalSearch] = useState(filters.searchText || '');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [filtersOpen, setFiltersOpen] = useSessionState('txFiltersOpen', false);
  const debounceRef = useRef(null);

  // Latest filters/callback for the debounce below, so a filter changed while
  // the timer is pending is not overwritten with a stale copy.
  const latestRef = useRef({ filters, onFiltersChange });
  useEffect(() => {
    latestRef.current = { filters, onFiltersChange };
  });

  // Debounce text search — only searchText is updated, and nothing is emitted
  // when it already matches (e.g. on mount).
  useEffect(() => {
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      const latest = latestRef.current;
      const next = filtersWithSearchText(latest.filters, localSearch);
      if (next) latest.onFiltersChange(next);
    }, 300);
    return () => clearTimeout(debounceRef.current);
  }, [localSearch]);

  const isMobile = useLayoutMode() === 'mobile';
  const periodMarkerRef = useRef(null);
  const periodBarStuck = useStuck(periodMarkerRef, isMobile);
  // Keep the selected year among the options; the arrows can move past them.
  const years = yearOptionsWithSelected(availableYears, fromMonthIndex(monthIndex).year);
  const panelRef = useRef(null);

  const toggleFilters = () => {
    setFiltersOpen((v) => !v);
    // The button can be pressed from far down the page when the row is sticky.
    if (!filtersOpen) requestAnimationFrame(() => panelRef.current?.scrollIntoView({ block: 'nearest' }));
  };

  const periodControl = dateRangeActive ? (
    <div className="flex min-h-10 items-center gap-3">
      <span className="text-sm font-semibold text-stone-900 dark:text-stone-100">Date range</span>
      <button
        type="button"
        onClick={() => onFiltersChange({ ...filters, dateStart: '', dateEnd: '' })}
        className={buttonClasses({ variant: 'secondary', size: 'sm' })}
      >
        Clear dates
      </button>
    </div>
  ) : (
    <PeriodStepper
      unit={viewMode === 'yearly' ? 'year' : 'month'}
      monthIndex={monthIndex}
      years={years}
      onChange={onPeriodChange}
      onToday={onToday}
    />
  );

  const hasActiveFilters = filters.searchText || filters.categoryId || filters.accountId || filters.type !== 'all' || filters.statusFilter !== 'all' || filters.amountExact || filters.dateStart || filters.dateEnd;

  const clearAll = () => {
    setLocalSearch('');
    onFiltersChange({ searchText: '', categoryId: '', accountId: '', type: 'all', statusFilter: 'all', amountExact: '', dateStart: '', dateEnd: '' });
  };

  return (
    <>
      {/* Row 1: View mode tabs + period + Filters toggle */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="View" className="inline-flex rounded-xl border border-stone-200 bg-stone-50/50 p-1 dark:border-stone-700 dark:bg-stone-700/50">
          {VIEW_MODES.map((mode) => (
            <button
              key={mode.value}
              type="button"
              aria-pressed={viewMode === mode.value}
              onClick={() => onViewModeChange(mode.value)}
              className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-all mobile:px-3 ${
                viewMode === mode.value
                  ? 'bg-stone-900 text-stone-50 shadow-sm dark:bg-stone-100 dark:text-stone-900'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {!isMobile && periodControl}
          {/* Filters toggle */}
          <button
            type="button"
            onClick={toggleFilters}
            aria-expanded={filtersOpen}
            className={`relative flex items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-medium shadow-sm transition-all focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 ${
              filtersOpen
                ? 'border-amber-300 bg-amber-500 text-stone-950 shadow-md shadow-amber-200/50 dark:shadow-none'
                : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 hover:shadow-md dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700'
            }`}
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 3c2.755 0 5.455.232 8.083.678.533.09.917.556.917 1.096v1.044a2.25 2.25 0 01-.659 1.591l-5.432 5.432a2.25 2.25 0 00-.659 1.591v2.927a2.25 2.25 0 01-1.244 2.013L9.75 21v-6.568a2.25 2.25 0 00-.659-1.591L3.659 7.409A2.25 2.25 0 013 5.818V4.774c0-.54.384-1.006.917-1.096A48.32 48.32 0 0112 3z" />
            </svg>
            Filters
            <svg className={`h-3 w-3 transition-transform ${filtersOpen ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
            </svg>
            {!filtersOpen && hasActiveFilters && (
              <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white dark:ring-stone-800" />
            )}
          </button>
        </div>
      </div>

      {isMobile && <div ref={periodMarkerRef} aria-hidden="true" />}
      {isMobile && (
        <div
          data-period-bar
          className="flex items-center gap-2 sticky top-[var(--top-bar-height,3.75rem)] z-20 -mx-4 mb-3 border-b border-stone-200/60 bg-paper px-4 py-2 sm:-mx-6 sm:px-6 dark:border-stone-700"
        >
          <div className="min-w-0 flex-1">{periodControl}</div>
          {periodBarStuck && (
            <button
              type="button"
              onClick={scrollToTop}
              aria-label="Back to top"
              title="Back to top"
              className={buttonClasses({ variant: 'secondary', size: 'sm', className: 'h-10 w-10 shrink-0 px-0!' })}
            >
              <svg aria-hidden="true" className="h-4 w-4 shrink-0" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 10.5L12 3m0 0l7.5 7.5M12 3v18" />
              </svg>
            </button>
          )}
        </div>
      )}

      {/* Rows 2-3: Collapsible filter panel */}
      {filtersOpen && <div ref={panelRef} className="mb-4 animate-fade-in space-y-4 mobile:scroll-mt-32">
      {/* Row 2: Search + quick filters */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Text search */}
        <div className="relative flex-1 min-w-[200px]">
          <svg className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-stone-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-5.197-5.197m0 0A7.5 7.5 0 105.196 5.196a7.5 7.5 0 0010.607 10.607z" />
          </svg>
          <input
            type="text"
            value={localSearch}
            onChange={(e) => setLocalSearch(e.target.value)}
            placeholder="Search description or payee…"
            className="w-full rounded-xl border border-stone-300 bg-stone-50/50 py-2 pl-9 pr-4 text-sm text-stone-900 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:placeholder-stone-500 dark:focus:bg-stone-700 placeholder:text-stone-400 transition-colors focus:border-transparent focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
          {localSearch && (
            <button
              type="button"
              onClick={() => setLocalSearch('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 hover:text-stone-600"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        {/* Category dropdown */}
        <select
          value={filters.categoryId || ''}
          onChange={(e) => onFiltersChange({ ...filters, categoryId: e.target.value })}
          className="rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 transition-colors focus:border-transparent focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:focus:bg-stone-700"
        >
          <option value="">All Categories</option>
          {categories.map((cat) => (
            <option key={cat.id} value={cat.id}>{categoryLabel(cat)} ({cat.type})</option>
          ))}
        </select>

        {/* Account dropdown */}
        <select
          value={filters.accountId || ''}
          onChange={(e) => onFiltersChange({ ...filters, accountId: e.target.value })}
          className="rounded-xl border border-stone-300 bg-stone-50/50 px-3 py-2 text-sm text-stone-900 transition-colors focus:border-transparent focus:bg-white focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:focus:bg-stone-700"
        >
          <option value="">All Accounts</option>
          {(accounts || []).map((a) => (
            <option key={a.id} value={a.id}>{maskAccountName(a.name)}{a.closed_at ? ' (Closed)' : ''}</option>
          ))}
        </select>

        {/* Type pills */}
        <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50/50 p-0.5 dark:border-stone-700 dark:bg-stone-700/50">
          {TYPE_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onFiltersChange({ ...filters, type: opt.value })}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                filters.type === opt.value
                  ? 'bg-stone-900 text-stone-50 shadow-sm dark:bg-stone-100 dark:text-stone-900'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Status pills */}
        <div className="inline-flex rounded-xl border border-stone-200 bg-stone-50/50 p-0.5 dark:border-stone-700 dark:bg-stone-700/50">
          {STATUS_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onFiltersChange({ ...filters, statusFilter: opt.value })}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-all ${
                (filters.statusFilter || 'all') === opt.value
                  ? 'bg-violet-500 text-white shadow-sm'
                  : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {/* Advanced toggle */}
        <button
          type="button"
          onClick={() => setShowAdvanced(!showAdvanced)}
          className="rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-medium text-stone-500 shadow-sm transition-all hover:bg-stone-50 hover:text-stone-700 focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-400 dark:hover:bg-stone-700 dark:hover:text-stone-300"
        >
          {showAdvanced ? 'Less' : 'More'}
          <svg className={`ml-1 inline h-3 w-3 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
          </svg>
        </button>
      </div>

      {/* Row 3: Advanced filters (collapsible) */}
      {showAdvanced && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-stone-200/60 bg-stone-50/30 p-3 dark:border-stone-700 dark:bg-stone-700/20">
          {/* Exact amount search */}
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-stone-500 dark:text-stone-400">Amount</label>
            <div className="relative">
              <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs text-stone-400 dark:text-stone-400">$</span>
              <input
                type="number"
                step="0.01"
                value={filters.amountExact || ''}
                onChange={(e) => onFiltersChange({ ...filters, amountExact: e.target.value })}
                placeholder="Exact amount"
                className="w-32 rounded-xl border border-stone-300 bg-white py-2 pl-7 pr-3 text-sm text-stone-900 placeholder:text-stone-400 transition-colors focus:border-transparent focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:placeholder-stone-500 dark:focus:bg-stone-700"
              />
            </div>
          </div>

          {/* Date range */}
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-stone-500 dark:text-stone-400">Date range</label>
            <input
              type="date"
              value={filters.dateStart || ''}
              onChange={(e) => onFiltersChange({ ...filters, dateStart: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors focus:border-transparent focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:focus:bg-stone-700"
            />
            <span className="text-xs text-stone-400 dark:text-stone-400">to</span>
            <input
              type="date"
              value={filters.dateEnd || ''}
              onChange={(e) => onFiltersChange({ ...filters, dateEnd: e.target.value })}
              className="rounded-xl border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 transition-colors focus:border-transparent focus:outline-none focus:ring-2 focus:ring-amber-500 dark:border-stone-600 dark:bg-stone-700/50 dark:text-stone-100 dark:focus:bg-stone-700"
            />
          </div>
        </div>
      )}

      </div>}

      {/* Active filter count + clear. Shown with the panel closed too, so a
          short list is never mistaken for the whole period. */}
      {hasActiveFilters && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="text-xs font-medium text-stone-500 dark:text-stone-400">
            {unavailable ? 'No results available' : resultCount == null ? 'Searching' : `${resultCount} result${resultCount !== 1 ? 's' : ''}`} in {scopeLabel}
          </span>
          <button
            type="button"
            onClick={clearAll}
            className="text-xs font-medium text-amber-600 transition-colors hover:text-amber-700 dark:text-amber-400 dark:hover:text-amber-300"
          >
            Clear all filters
          </button>
        </div>
      )}
    </>
  );
}
