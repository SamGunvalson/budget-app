import { useCallback, useEffect, useLayoutEffect, useRef, useState, useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { isAvailableCategory } from '../utils/categoryArchive';
import { useQueryClient } from '@tanstack/react-query';
import TransactionForm from '../components/transactions/TransactionForm';
import TransactionList from '../components/transactions/TransactionList';
import TransactionFilters from '../components/transactions/TransactionFilters';
import BulkActionBar from '../components/transactions/BulkActionBar';
import RecurringForm from '../components/transactions/RecurringForm';
import RecurringGroupForm from '../components/transactions/RecurringGroupForm';
import UpcomingRecurring from '../components/reports/UpcomingRecurring';
import Modal, { ConfirmDeleteModal } from '../components/common/Modal';
import AmountInput from '../components/common/AmountInput';
import TopBar from '../components/common/TopBar';
import PageHeader from '../components/common/PageHeader';
import useTransactionManager from '../hooks/useTransactionManager';
import {
  createTransactionOffline as createTransaction,
  createAsymmetricTransferOffline,
  createTransferOffline as createTransfer,
  createLinkedTransferOffline as createLinkedTransfer,
  createAdjustmentOffline as createAdjustment,
  bulkUpdateTransactionsOffline as bulkUpdateTransactions,
  bulkDeleteTransactionsOffline as bulkDeleteTransactions,
} from '../services/offlineAware';
import {
  useTransactions,
  useTransactionsForMonths,
  useTransactionsForYears,
  transactionListKey,
  transactionMonthKey,
  transactionYearKey,
  useCategories,
  useAccounts,
  useUserPreference,
  usePendingReviewCount,
  useNeedsReviewCount,
} from '../hooks/queries';
import BulkEditModal from '../components/transactions/BulkEditModal';
import {
  createRecurringTemplate,
  updateRecurringTemplate,
  createRecurringGroup,
  updateRecurringGroup,
  generateProjectedTransactions,
  recalculateStatementPayment,
  refreshRecurringTemplateFamily,
  getRecurringTemplateById,
  getRecurringTemplates,
  PROJECTION_WINDOW_DAYS,
} from '../services/recurring';
import { buildTemplateLookup, groupTransactions } from '../utils/transactionGrouping';
import { splitSourceTransaction } from '../utils/splitConfirm';
import {
  dateRangeBounds,
  fromMonthIndex,
  isInBounds,
  monthIndexLabel,
  monthIndexOfDate,
  monthSpanLabel,
  monthsInWindow,
  nearestToTodayId,
  toMonthIndex,
  updateAcrossPeriods,
  windowAround,
} from '../utils/periodWindow';
import { toCents, getTodayString } from '../utils/helpers';
import { getFavoriteAccountIds } from '../services/accounts';
import useMonthYear from '../hooks/useMonthYear';
import useAvailableYears from '../hooks/useAvailableYears';
import useSessionState from '../hooks/useSessionState';
import usePageActions from '../hooks/usePageActions';
import { accentToneClasses, buttonClasses } from '../utils/buttonClasses';
import { getPartnership, getPartnerEmail, getPartnerId } from '../services/partnerships';
import { createSplitExpense, getSplitTransactionIds, getSplitByTransaction, deleteSplitExpense, computeShares } from '../services/splitExpenses';
import { getCurrentUser } from '../services/backend';
import SplitExpenseForm from '../components/splits/SplitExpenseForm';
import {
  visibleSelection,
  buildStatusMap,
  hasNonPostedSelection,
} from '../utils/selectionRules';
import {
  QUICK_TRANSACTION_TEMPLATES_KEY,
  normalizeQuickTransactionTemplates,
} from '../services/quickTransactions';
import { hapticSuccess, hapticTap } from '../utils/haptics';
import { isQueryUnavailable } from '../utils/queryState';
import { transferEditProps } from '../utils/transactionFormRules';
import DataUnavailable from '../components/common/DataUnavailable';

// ================================================
// TransactionsPage
// ================================================
const PENDING_REVIEW_FILTERS = { statusFilter: 'pending' };
// The imported queue shows every flagged row; ledger filters do not apply.
const IMPORTED_REVIEW_FILTERS = {};
const NO_PERIODS = [];
const NO_TRANSACTIONS = [];
// What to load for each all-dates queue.
const QUEUE_QUERIES = { pending: { status: 'pending' }, imported: { needsReview: true } };

// Stable `combine` for the per-period queries, so `data` keeps its identity
// until a period's rows change.
function combinePeriods(results) {
  return {
    data: results.map((q) => q.data),
    loading: results.map((q) => q.isLoading),
    unavailable: results.map((q) => isQueryUnavailable(q)),
    isFetching: results.some((q) => q.isFetching),
    error: results.find((q) => q.error)?.error ?? null,
  };
}
const QUEUE_EYEBROWS = { pending: 'Pending review', imported: 'Imported from email' };


// Shared by the desktop header buttons and the mobile floating actions.
function RecurringIcon({ className }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992v-.001M2.985 19.644v-4.992m0 0h4.992m-4.993 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182M2.985 19.644l3.181-3.183" />
    </svg>
  );
}

function QuickIcon({ className }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
    </svg>
  );
}

export default function TransactionsPage() {
  const { month, year, setMonthYear, resetIfNewMonth } = useMonthYear();
  const { years: availableYears } = useAvailableYears();
  const [searchParams] = useSearchParams();
  const accountFilterParam = searchParams.get('account') || '';
  const reviewPending = searchParams.get('status') === 'pending';
  const reviewImported = !reviewPending && searchParams.get('review') === 'imported';
  // All-dates queues replace the monthly/yearly ledger.
  const queue = reviewPending ? 'pending' : reviewImported ? 'imported' : null;
  const pendingCount = usePendingReviewCount().data ?? 0;
  const importedCount = useNeedsReviewCount().data ?? 0;
  const queryClient = useQueryClient();

  // Filter state
  const [periodFilters, setFilters] = useState({
    searchText: '',
    categoryId: '',
    accountId: accountFilterParam,
    type: 'all', // 'all' | 'income' | 'expense' | 'transfer'
    statusFilter: 'all', // 'all' | 'posted' | 'pending' | 'projected'
    amountExact: '',
    dateStart: '',
    dateEnd: '',
  });

  // The all-dates queue is independent of filters applied in the ledger.
  const filters = reviewPending
    ? PENDING_REVIEW_FILTERS
    : reviewImported ? IMPORTED_REVIEW_FILTERS : periodFilters;

  // ── Period ─────────────────────────────────────────────────────────────────
  const [viewMode, setViewMode] = useSessionState('transactionsViewMode', 'timeline'); // 'timeline' | 'monthly' | 'yearly'
  // Months the timeline has loaded, and the one it is showing. Scrolling moves
  // `shownMonth` only; the month shared with other pages follows jumps.
  const [timelineWindow, setTimelineWindow] = useState(() => windowAround(toMonthIndex(month, year)));
  const [shownMonth, setShownMonth] = useState(() => toMonthIndex(month, year));
  const [jumpCount, setJumpCount] = useState(0);

  // A date range loads everything it covers, whatever the view. It isn't limited
  // to the years in the picker: transactions can be dated beyond those.
  const { dateStart, dateEnd } = periodFilters;
  const range = useMemo(
    () => (queue ? null : dateRangeBounds(dateStart, dateEnd)),
    [queue, dateStart, dateEnd],
  );
  // Queues and date ranges are one query; otherwise there is one per period.
  const listFilters = queue ? QUEUE_QUERIES[queue] : range;
  const showTimeline = !listFilters && viewMode === 'timeline';
  const showYear = !listFilters && viewMode === 'yearly';

  // ── react-query data sources ───────────────────────────────────────────────
  const monthIndexes = useMemo(() => {
    if (listFilters || viewMode === 'yearly') return NO_PERIODS;
    return viewMode === 'timeline' ? monthsInWindow(timelineWindow) : [toMonthIndex(month, year)];
  }, [listFilters, viewMode, timelineWindow, month, year]);
  const yearList = useMemo(() => (showYear ? [year] : NO_PERIODS), [showYear, year]);
  const listQuery = useTransactions(listFilters ?? {}, { enabled: listFilters != null });
  const monthQueries = useTransactionsForMonths(
    useMemo(() => monthIndexes.map(fromMonthIndex), [monthIndexes]),
    { combine: combinePeriods },
  );
  const yearQueries = useTransactionsForYears(yearList, { combine: combinePeriods });
  const periodQueries = monthIndexes.length > 0 ? monthQueries : yearQueries;
  const categoriesQuery = useCategories();
  const accountsQuery = useAccounts();
  const quickTemplatesQuery = useUserPreference(QUICK_TRANSACTION_TEMPLATES_KEY);

  const transactions = useMemo(
    () => (listFilters ? listQuery.data ?? [] : periodQueries.data.flatMap((rows) => rows ?? [])),
    [listFilters, listQuery.data, periodQueries.data],
  );
  const categories = useMemo(() => categoriesQuery.data ?? [], [categoriesQuery.data]);
  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  const quickTemplates = useMemo(
    () =>
      normalizeQuickTransactionTemplates(quickTemplatesQuery.data).filter(
        (t) => t.is_active !== false,
      ),
    [quickTemplatesQuery.data],
  );

  // favoriteAccountIds — not yet served by react-query (single user pref). Loaded once.
  const [favoriteAccountIds, setFavoriteAccountIds] = useState([]);
  useEffect(() => {
    let cancelled = false;
    getFavoriteAccountIds()
      .then((ids) => { if (!cancelled) setFavoriteAccountIds(ids); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const [mutationError, setMutationError] = useState('');
  // The timeline opens once its first three months are in. Months added later
  // load beside the list instead of replacing it.
  const periodsLoading = periodQueries.loading.some((loading, i) =>
    loading && !(showTimeline && Math.abs(monthIndexes[i] - timelineWindow.center) > 1));
  const isLoading =
    (listFilters ? listQuery.isLoading : periodsLoading) ||
    categoriesQuery.isLoading ||
    accountsQuery.isLoading;
  // Without the list itself, show "unavailable" instead of "No transactions".
  // One failed timeline month gets its own retry row.
  const listUnavailable = listFilters
    ? isQueryUnavailable(listQuery)
    : showTimeline
      ? periodQueries.unavailable.every(Boolean)
      : periodQueries.unavailable.some(Boolean);
  const listShown = !isLoading && !listUnavailable;
  const listError = listFilters ? listQuery.error : periodQueries.error;
  const listFetching = listFilters ? listQuery.isFetching : periodQueries.isFetching;
  const hasFailedPeriod = !listFilters && periodQueries.unavailable.some(Boolean);
  const loadError =
    mutationError ||
    (listUnavailable || hasFailedPeriod ? '' : listError?.message) ||
    categoriesQuery.error?.message ||
    accountsQuery.error?.message ||
    '';

  // setTransactions — proxy that writes to the active transactions query caches so
  // useTransactionManager's optimistic edits survive until the bridge invalidation
  // refetches the real data from Dexie/server.
  const setTransactions = useCallback((updater) => {
    if (listFilters) {
      queryClient.setQueryData(transactionListKey(listFilters), (prev) => {
        const next = typeof updater === 'function' ? updater(prev ?? []) : updater;
        return next.filter((tx) => {
          if (range) return isInBounds(tx.transaction_date, range);
          return reviewPending ? tx.status === 'pending' : tx.needs_review;
        });
      });
      return;
    }
    const periods = [
      ...monthIndexes.map((index) => {
        const { month: m, year: y } = fromMonthIndex(index);
        return { key: transactionMonthKey(m, y), contains: (date) => monthIndexOfDate(date) === index };
      }),
      ...yearList.map((y) => ({
        key: transactionYearKey(y),
        contains: (date) => Number(date.slice(0, 4)) === y,
      })),
    ].map((p) => ({ ...p, data: queryClient.getQueryData(p.key) }));
    updateAcrossPeriods(periods, updater).forEach((data, i) => {
      if (data !== periods[i].data) queryClient.setQueryData(periods[i].key, data);
    });
  }, [queryClient, listFilters, range, reviewPending, monthIndexes, yearList]);

  const retryList = () => {
    if (listFilters) {
      listQuery.refetch();
      return;
    }
    for (const index of monthIndexes) {
      const { month: m, year: y } = fromMonthIndex(index);
      queryClient.refetchQueries({ queryKey: transactionMonthKey(m, y), exact: true });
    }
    for (const y of yearList) queryClient.refetchQueries({ queryKey: transactionYearKey(y), exact: true });
  };

  // Changing the view or period clears the selection and unsaved edits. Moving
  // around the timeline, or setting a date range, keeps them.
  const periodKey = queue ?? (viewMode === 'timeline' ? 'timeline' : `${viewMode}-${month}-${year}`);
  // Auto-scroll once per shown period, but preserve the user's scroll position
  // during same-period data refreshes (e.g. saving edits).
  const scrollKey = range ? `range-${range.dateFrom}-${range.dateTo}` : `${periodKey}-${jumpCount}`;

  // Modal state
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showQuickModal, setShowQuickModal] = useState(false);
  const [showRecurringPanel, setShowRecurringPanel] = useState(false);
  const [showRecurringForm, setShowRecurringForm] = useState(false);
  const [showGroupForm, setShowGroupForm] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(null);
  const [editingGroup, setEditingGroup] = useState(null);
  const [recurringKey, setRecurringKey] = useState(0);
  const [bulkEditGroup, setBulkEditGroup] = useState(null); // Transaction[] for bulk edit modal
  const [deletingGroup, setDeletingGroup] = useState(null); // Transaction[] pending group delete
  const [isDeletingGroup, setIsDeletingGroup] = useState(false);

  // Grouping state
  const [recurringTemplates, setRecurringTemplates] = useState([]);
  const [expandedGroups, setExpandedGroups] = useState(new Set());

  const toggleGroupExpand = useCallback((groupKey) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  }, []);

  // Split state
  const [partnership, setPartnership] = useState(null);
  const [partnerEmail, setPartnerEmail] = useState('');
  const [partnerId, setPartnerId] = useState(null);
  const [currentUser, setCurrentUser] = useState(null);
  const [splitTransactionIds, setSplitTransactionIds] = useState(new Set());
  const [splittingTransaction, setSplittingTransaction] = useState(null);
  const [splitLoading, setSplitLoading] = useState(false);
  const [selectedQuickTemplate, setSelectedQuickTemplate] = useState(null);
  const [quickAmount, setQuickAmount] = useState('');
  const [quickDate, setQuickDate] = useState(getTodayString());
  const [quickSaving, setQuickSaving] = useState(false);
  const [quickError, setQuickError] = useState('');

  // Split tables are not Dexie-mirrored, so the query bridge never sees
  // them: every split write on this page must invalidate explicitly.
  const invalidateSplitExpenses = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['split_expenses'] });
  }, [queryClient]);

  // Transaction management hook
  const handleError = useCallback((msg) => setMutationError(msg), []);
  const mgr = useTransactionManager({
    transactions,
    setTransactions,
    onError: handleError,
  });
  const { reset } = mgr;

  useEffect(() => { document.title = 'Budget App | Transactions'; }, []);

  // Load partnership + split transaction IDs (once)
  useEffect(() => {
    async function loadPartnership() {
      try {
        const [user, p] = await Promise.all([getCurrentUser(), getPartnership()]);
        setCurrentUser(user);
        setPartnership(p);
        if (p && user) {
          setPartnerEmail(await getPartnerEmail(p, user.id));
          setPartnerId(getPartnerId(p, user.id));
          const ids = await getSplitTransactionIds(p.id);
          setSplitTransactionIds(ids);
        }
      } catch { /* non-fatal */ }
    }
    loadPartnership();
  }, []);

  // ---------- Reset selection on period/view change ----------
  // Render-time pattern (avoids set-state-in-effect lint rule).
  const [lastPeriodKey, setLastPeriodKey] = useState(periodKey);
  if (lastPeriodKey !== periodKey) {
    setLastPeriodKey(periodKey);
    reset();
    setMutationError('');
  }

  // ---------- Load recurring templates (for grouping) ----------
  useEffect(() => {
    let cancelled = false;
    getRecurringTemplates()
      .then((data) => { if (!cancelled) setRecurringTemplates(data); })
      .catch(() => {}); // non-fatal
    return () => { cancelled = true; };
  }, [recurringKey]); // refresh when recurring templates change

  const templateLookup = useMemo(
    () => buildTemplateLookup(recurringTemplates),
    [recurringTemplates],
  );

  // ---------- Client-side filter & sort ----------
  const today = getTodayString();
  const filteredSorted = useMemo(() => {
    let result = [...transactions];

    // Text search (description + payee)
    if (filters.searchText) {
      const q = filters.searchText.toLowerCase();
      result = result.filter(
        (t) =>
          (t.description || '').toLowerCase().includes(q) ||
          (t.payee || '').toLowerCase().includes(q)
      );
    }

    // Category filter
    if (filters.categoryId) {
      result = result.filter((t) => t.category_id === filters.categoryId);
    }

    // Account filter
    if (filters.accountId) {
      result = result.filter((t) => t.account_id === filters.accountId);
    }

    // Status filter
    if (filters.statusFilter && filters.statusFilter !== 'all') {
      result = result.filter((t) => t.status === filters.statusFilter);
    }

    // Type filter
    if (filters.type === 'income') {
      result = result.filter((t) => t.is_income && t.categories?.type !== 'transfer');
    } else if (filters.type === 'expense') {
      result = result.filter((t) => !t.is_income && t.categories?.type !== 'transfer');
    } else if (filters.type === 'transfer') {
      result = result.filter((t) => t.categories?.type === 'transfer');
    }

    // Exact amount search
    if (filters.amountExact) {
      const targetCents = toCents(Math.abs(Number(filters.amountExact)));
      result = result.filter((t) => Math.abs(t.amount) === targetCents);
    }

    // Date range
    if (filters.dateStart) {
      result = result.filter((t) => t.transaction_date >= filters.dateStart);
    }
    if (filters.dateEnd) {
      result = result.filter((t) => t.transaction_date <= filters.dateEnd);
    }

    // Sort
    result.sort((a, b) => {
      let aVal, bVal;
      switch (mgr.sortColumn) {
        case 'transaction_date':
          aVal = a.transaction_date;
          bVal = b.transaction_date;
          break;
        case 'description':
          aVal = (a.description || '').toLowerCase();
          bVal = (b.description || '').toLowerCase();
          break;
        case 'payee':
          aVal = (a.payee || '').toLowerCase();
          bVal = (b.payee || '').toLowerCase();
          break;
        case 'category':
          aVal = (a.categories?.name || '').toLowerCase();
          bVal = (b.categories?.name || '').toLowerCase();
          break;
        case 'account':
          aVal = (a.accounts?.name || '').toLowerCase();
          bVal = (b.accounts?.name || '').toLowerCase();
          break;
        case 'amount':
          aVal = Math.abs(a.amount);
          bVal = Math.abs(b.amount);
          break;
        default:
          aVal = a.transaction_date;
          bVal = b.transaction_date;
      }
      if (aVal < bVal) return mgr.sortDirection === 'asc' ? -1 : 1;
      if (aVal > bVal) return mgr.sortDirection === 'asc' ? 1 : -1;
      return 0;
    });

    return result;
  }, [transactions, filters, mgr.sortColumn, mgr.sortDirection]);

  // ---------- Selection limited to what the filters show ----------
  // mgr.selectedIds survives filter changes, so it can hold rows that are no
  // longer listed. Everything that displays or acts on the selection uses
  // this intersection, so bulk actions never touch hidden rows. While the list
  // itself is replaced (loading or unavailable), nothing is listed.
  const listedTransactions = listShown ? filteredSorted : NO_TRANSACTIONS;
  const visibleSelectedIds = useMemo(
    () => visibleSelection(mgr.selectedIds, listedTransactions),
    [mgr.selectedIds, listedTransactions],
  );

  const statusById = useMemo(() => buildStatusMap(transactions), [transactions]);
  const hasNonPostedSelected = useMemo(
    () => hasNonPostedSelection(visibleSelectedIds, statusById),
    [visibleSelectedIds, statusById],
  );
  const hasNeedsReviewSelected = useMemo(
    () => listedTransactions.some((t) => t.needs_review && visibleSelectedIds.has(t.id)),
    [listedTransactions, visibleSelectedIds],
  );
  const unreviewedVisibleIds = useMemo(
    () => (reviewImported ? listedTransactions.filter((t) => t.needs_review).map((t) => t.id) : []),
    [reviewImported, listedTransactions],
  );

  // ---------- Group transactions for display ----------
  const groupedItems = useMemo(
    () => groupTransactions(filteredSorted, templateLookup),
    [filteredSorted, templateLookup],
  );

  // ---------- Period navigation ----------
  const hasListFilters = !queue && Boolean(
    filters.searchText || filters.categoryId || filters.accountId || filters.type !== 'all' ||
    filters.statusFilter !== 'all' || filters.amountExact,
  );
  const sortedByDate = mgr.sortColumn === 'transaction_date';
  const scrollTargetId = useMemo(() => nearestToTodayId(filteredSorted, today), [filteredSorted, today]);

  const jumpTo = useCallback((index) => {
    const target = fromMonthIndex(index);
    setMonthYear(target.month, target.year);
    setShownMonth(index);
    setJumpCount((n) => n + 1);
    // Under another sort the months are mixed, so scrolling can't show one.
    setTimelineWindow((w) =>
      sortedByDate && index >= w.start && index <= w.end ? w : windowAround(index));
  }, [setMonthYear, sortedByDate]);

  const jumpToToday = () => jumpTo(monthIndexOfDate(getTodayString()));

  const changeViewMode = (mode) => {
    if (mode === viewMode) return;
    jumpTo(viewMode === 'timeline' ? shownMonth : toMonthIndex(month, year));
    setViewMode(mode);
  };

  // A new month started since the period was chosen: go to it on arrival, and
  // when the app is brought back to the front (unless something is being edited).
  const busy = mgr.pendingEdits.size > 0 || mgr.editingTransaction != null || visibleSelectedIds.size > 0 ||
    showCreateModal || showQuickModal || showRecurringForm || showGroupForm || editingTemplate != null ||
    editingGroup != null || bulkEditGroup != null || deletingGroup != null || splittingTransaction != null;
  const busyRef = useRef(busy);
  useEffect(() => { busyRef.current = busy; });
  useEffect(() => {
    const followCalendar = () => {
      if (document.visibilityState !== 'visible' || busyRef.current) return;
      const now = resetIfNewMonth();
      if (now) jumpTo(toMonthIndex(now.month, now.year));
    };
    followCalendar();
    document.addEventListener('visibilitychange', followCalendar);
    return () => document.removeEventListener('visibilitychange', followCalendar);
  }, [resetIfNewMonth, jumpTo]);

  const loadEdge = useCallback((edge) => {
    setTimelineWindow((w) => (edge === 'older' ? { ...w, start: w.start - 1 } : { ...w, end: w.end + 1 }));
  }, []);
  const retryMonth = useCallback((index) => {
    const { month: m, year: y } = fromMonthIndex(index);
    queryClient.refetchQueries({ queryKey: transactionMonthKey(m, y), exact: true });
  }, [queryClient]);

  const firstMonth = toMonthIndex(1, Math.min(...availableYears));
  const lastMonth = toMonthIndex(12, Math.max(...availableYears));
  // Months still loading at either end are represented by their load row.
  const timeline = useMemo(() => {
    if (!showTimeline) return null;
    const states = monthIndexes.map((index, i) => ({
      index,
      loading: periodQueries.loading[i],
      failed: periodQueries.unavailable[i],
    }));
    const oldest = states[0];
    const newest = states[states.length - 1];
    const edge = (state, next, exists, auto) => {
      if (state.loading) return { label: monthIndexLabel(state.index), loading: true, auto: false };
      return exists ? { label: monthIndexLabel(next), loading: false, auto } : undefined;
    };
    return {
      months: states.filter((s) => !s.loading),
      edges: {
        // Older months load on scroll only in the plain newest-first list: a
        // filter with few matches would otherwise pull in the whole history.
        older: edge(oldest, oldest.index - 1, oldest.index > firstMonth,
          sortedByDate && mgr.sortDirection === 'desc' && !hasListFilters && !oldest.failed),
        newer: edge(newest, newest.index + 1, newest.index < lastMonth, false),
      },
      filtered: hasListFilters,
      today,
      scrollMonth: shownMonth,
      onLoad: loadEdge,
      onRetryMonth: retryMonth,
      onVisibleMonthChange: setShownMonth,
    };
  }, [
    showTimeline, monthIndexes, periodQueries.loading, periodQueries.unavailable, firstMonth, lastMonth,
    sortedByDate, mgr.sortDirection, hasListFilters, today, shownMonth, loadEdge, retryMonth,
  ]);

  const scopeLabel = range
    ? 'the selected dates'
    : showTimeline
      ? monthSpanLabel(timelineWindow.start, timelineWindow.end)
      : showYear ? String(year) : monthIndexLabel(toMonthIndex(month, year));
  const periodLabel = queue
    ? QUEUE_EYEBROWS[queue]
    : range ? 'Date range' : showTimeline ? monthIndexLabel(shownMonth) : scopeLabel;

  // ---------- Sort handler ----------
  // (provided by mgr.handleSort)

  // ---------- CRUD handlers ----------
  const handleCreate = async (values) => {
    const { isSplit, ...rest } = values;
    const created = await createTransaction(rest);
    setTransactions((prev) => [created, ...prev]);
    setShowCreateModal(false);
    hapticSuccess();
    if (isSplit && partnership) {
      setSplittingTransaction(created);
    }
  };

  const handleCreateTransfer = async (values) => {
    const [outgoing, incoming] = await createTransfer(values);
    setTransactions((prev) => [outgoing, incoming, ...prev]);
    setShowCreateModal(false);
    hapticSuccess();
  };

  const handleCreateAsymmetricTransfer = async (values) => {
    const [outgoing, incoming] = await createAsymmetricTransferOffline(values);
    setTransactions((prev) => [outgoing, incoming, ...prev]);
    setShowCreateModal(false);
    hapticSuccess();
  };

  const handleCreateLinkedTransfer = async (values) => {
    const { isSplit, ...rest } = values;
    const [mainLeg, companionLeg] = await createLinkedTransfer(rest);
    setTransactions((prev) => [mainLeg, companionLeg, ...prev]);
    setShowCreateModal(false);
    hapticSuccess();
    if (isSplit && partnership) {
      setSplittingTransaction(mainLeg);
    }
  };

  const handleCreateAdjustment = async (values) => {
    const created = await createAdjustment(values);
    setTransactions((prev) => [created, ...prev]);
    setShowCreateModal(false);
    hapticSuccess();
  };

  const openQuickModal = () => {
    setShowQuickModal(true);
    setSelectedQuickTemplate(null);
    setQuickAmount('');
    setQuickDate(getTodayString());
    setQuickError('');
  };

  // Mobile action bar (desktop keeps the header buttons below).
  usePageActions([
    {
      id: 'recurring',
      label: showRecurringPanel ? 'Hide recurring' : 'Show recurring',
      variant: 'icon',
      pressed: showRecurringPanel,
      icon: <RecurringIcon className="h-5 w-5" />,
      onSelect: () => setShowRecurringPanel((open) => !open),
    },
    {
      id: 'quick',
      label: 'Quick',
      variant: 'secondary',
      tone: 'accent',
      icon: <QuickIcon className="h-4 w-4" />,
      onSelect: openQuickModal,
    },
    {
      id: 'add',
      label: 'Add transaction',
      variant: 'primary',
      icon: (
        <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
        </svg>
      ),
      onSelect: () => setShowCreateModal(true),
    },
  ]);

  const handleQuickSubmit = async (e) => {
    e.preventDefault();
    if (!selectedQuickTemplate) return;
    if (!categories.some((c) => c.id === selectedQuickTemplate.category_id && isAvailableCategory(c))) {
      setQuickError('This template uses an unavailable category. Change it in Settings or restore the category.');
      return;
    }
    const amountNum = Number(quickAmount);
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      setQuickError('Amount must be greater than 0.');
      return;
    }
    if (!quickDate) {
      setQuickError('Date is required.');
      return;
    }

    setQuickSaving(true);
    setQuickError('');
    try {
      const amountCents = toCents(amountNum);
      const created = await createTransaction({
        account_id: selectedQuickTemplate.account_id,
        category_id: selectedQuickTemplate.category_id,
        amount: amountCents,
        description: selectedQuickTemplate.description,
        payee: selectedQuickTemplate.payee || null,
        transaction_date: quickDate,
        is_income: selectedQuickTemplate.is_income,
      });
      setTransactions((prev) => [created, ...prev]);

      if (selectedQuickTemplate.is_split && partnership && currentUser) {
        const partnerIdForSplit = getPartnerId(partnership, currentUser.id);
        if (partnerIdForSplit) {
          const { payerShare, partnerShare, paidByUserId } = computeShares(
            Math.abs(amountCents),
            selectedQuickTemplate.split_method,
            selectedQuickTemplate.split_payer,
            selectedQuickTemplate.split_partner_share_pct,
            currentUser.id,
            partnerIdForSplit,
          );
          await createSplitExpense({
            partnershipId: partnership.id,
            description:
              selectedQuickTemplate.description ||
              selectedQuickTemplate.label ||
              created.description,
            totalAmount: Math.abs(amountCents),
            payerShare,
            partnerShare,
            paidByUserId,
            transactionId: created.id,
            expenseDate: quickDate,
          });
          invalidateSplitExpenses();
          setSplitTransactionIds((prev) => new Set([...prev, created.id]));
        }
      }

      setShowQuickModal(false);
      hapticSuccess();
      setSelectedQuickTemplate(null);
      setQuickAmount('');
      setQuickDate(getTodayString());
    } catch (err) {
      setQuickError(err?.message || 'Failed to create quick transaction.');
    } finally {
      setQuickSaving(false);
    }
  };

  // ---------- Update wrappers (intercept isSplit) ----------
  const handleUpdateWithSplit = async (values) => {
    const { isSplit, ...rest } = values;
    const editingTx = mgr.editingTransaction;
    await mgr.handleUpdate(rest);
    if (isSplit && partnership && editingTx) {
      setSplittingTransaction({
        id: editingTx.id,
        payee: rest.payee,
        description: rest.description,
        amount: rest.amount,
        transaction_date: rest.transaction_date,
      });
    }
  };

  const handleUpdateLinkedTransferWithSplit = async (values) => {
    const { isSplit, ...rest } = values;
    const editingTx = mgr.editingTransaction;
    await mgr.handleUpdateLinkedTransfer(rest);
    if (isSplit && partnership && editingTx) {
      setSplittingTransaction({
        id: editingTx.id,
        payee: rest.payee,
        description: rest.description,
        amount: rest.amount,
        transaction_date: rest.transaction_date,
      });
    }
  };

  // ---------- Recurring handlers ----------
  const invalidateRecurringSideEffects = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ['transactions'], refetchType: 'active' });
    queryClient.invalidateQueries({ queryKey: ['accounts'], refetchType: 'active' });
  }, [queryClient]);

  const handleCreateRecurring = async (values) => {
    await createRecurringTemplate(values);
    // Generate projected transactions immediately so they appear without a page refresh
    await generateProjectedTransactions({ windowDays: PROJECTION_WINDOW_DAYS });
    invalidateRecurringSideEffects();
    setShowRecurringForm(false);
    setRecurringKey((k) => k + 1); // refresh the panel
  };

  const handleUpdateRecurring = async (values) => {
    // Update the template, clear future projected/pending rows, then regenerate.
    await updateRecurringTemplate(editingTemplate.id, values);
    await refreshRecurringTemplateFamily(editingTemplate.id, {
      windowDays: PROJECTION_WINDOW_DAYS,
    });
    invalidateRecurringSideEffects();
    setEditingTemplate(null);
    setRecurringKey((k) => k + 1);
  };

  const handleEditTemplate = (template) => {
    setEditingTemplate(template);
  };

  const handleEditGroup = (group) => {
    setEditingGroup(group);
  };

  // ---------- Group bulk handlers ----------
  // handleConfirmWithSplit is a useCallback defined below. We capture it via
  // a ref so handleConfirmAll itself doesn't change identity every render.
  const handleConfirmWithSplitRef = useRef(null);
  const handleConfirmAll = useCallback((children) => {
    children
      .filter((c) => c.status !== 'posted')
      .forEach((c) => handleConfirmWithSplitRef.current?.(c.id));
  }, []);

  const handleRecalculate = useCallback(async (txId) => {
    try {
      await recalculateStatementPayment(txId);
      invalidateRecurringSideEffects();
    } catch (err) {
      handleError(err?.message || 'Failed to recalculate payment.');
    }
  }, [invalidateRecurringSideEffects, handleError]);

  const handleSkipAll = useCallback((children) => {
    children
      .filter((c) => c.status !== 'posted')
      .forEach((c) => mgr.handleSkip(c.id));
    // mgr identity changes each render but mgr.handleSkip is a stable useCallback.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mgr.handleSkip]);

  const handleEditAll = useCallback((children) => {
    setBulkEditGroup(children);
  }, []);

  const handleDeleteAll = useCallback((children) => {
    setDeletingGroup(children);
  }, []);

  const handleBulkEditSubmit = async (fields) => {
    if (!bulkEditGroup) return;
    const updates = bulkEditGroup.map((c) => ({ id: c.id, ...fields }));
    // The wrapper returns the updated rows with fresh category/account joins
    // (online from the RPC, offline from the local tables); use them so the
    // embedded `categories` object follows a category change.
    const results = await bulkUpdateTransactions(updates);
    setTransactions((prev) => {
      const map = new Map(results.map((r) => [r.id, r]));
      return prev.map((t) => map.get(t.id) || t);
    });
    setBulkEditGroup(null);
  };

  const handleDeleteGroupConfirm = async () => {
    if (!deletingGroup) return;
    setIsDeletingGroup(true);
    try {
      await bulkDeleteTransactions(deletingGroup.map((c) => c.id));
      setTransactions((prev) =>
        prev.filter((t) => !deletingGroup.some((c) => c.id === t.id))
      );
      setDeletingGroup(null);
    } catch (err) {
      setMutationError(err?.message || 'Failed to delete transactions.');
    } finally {
      setIsDeletingGroup(false);
    }
  };

  // ---------- Confirm with auto-split ----------
  const handleConfirmWithSplit = useCallback(async (txId) => {
    const confirmed = await mgr.handleConfirm(txId);
    // A failed confirm leaves the row unposted; do not record a split for it.
    if (!confirmed) return;
    hapticTap();
    if (confirmed.recurring_template_id && partnership && currentUser) {
      try {
        const tpl = await getRecurringTemplateById(confirmed.recurring_template_id);
        const tx = tpl && splitSourceTransaction(confirmed, tpl, transactions);
        if (tx && tpl.is_split && !tpl.is_transfer) {
          // The template may only hold a placeholder; split what was confirmed.
          const totalAmount = Math.abs(tx.amount ?? tpl.amount);
          const pid = getPartnerId(partnership, currentUser.id);
          const { payerShare, partnerShare, paidByUserId } = computeShares(
            totalAmount,
            tpl.split_method,
            tpl.split_payer,
            tpl.split_partner_share_pct,
            currentUser.id,
            pid,
          );
          await createSplitExpense({
            partnershipId: partnership.id,
            description: tx.description || tpl.description,
            totalAmount,
            payerShare,
            partnerShare,
            paidByUserId,
            transactionId: tx.id,
            expenseDate: tx.transaction_date,
          });
          invalidateSplitExpenses();
          setSplitTransactionIds((prev) => new Set([...prev, tx.id]));
        }
      } catch (err) {
        console.warn('handleConfirmWithSplit: failed to create split expense:', err?.message);
      }
    }
    // mgr.handleConfirm is a stable useCallback; depending on it (not on the
    // whole mgr object, whose identity changes each render) is intentional.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transactions, mgr.handleConfirm, partnership, currentUser, invalidateSplitExpenses]);
  // Keep ref in sync so handleConfirmAll always invokes the latest closure.
  useLayoutEffect(() => {
    handleConfirmWithSplitRef.current = handleConfirmWithSplit;
  }, [handleConfirmWithSplit]);

  // Stable wrapper for onSplit so memoized rows don't re-render when other
  // page state changes.
  const handleSplitRow = useCallback((tx) => {
    setSplittingTransaction(tx);
  }, []);
  const onSplitProp = partnership ? handleSplitRow : undefined;

  const handleCreateGroup = async (parentData, childrenData) => {

    await createRecurringGroup(parentData, childrenData);
    // Generate projected transactions immediately so they appear without a page refresh
    await generateProjectedTransactions({ windowDays: PROJECTION_WINDOW_DAYS });
    invalidateRecurringSideEffects();
    setShowGroupForm(false);
    setRecurringKey((k) => k + 1);
  };

  const handleUpdateGroup = async (parentData, childrenData) => {
    if (!editingGroup) return;
    // Update the group, clear future projected/pending rows, then regenerate.
    await updateRecurringGroup(editingGroup.id, parentData, childrenData);
    await refreshRecurringTemplateFamily(editingGroup.id, {
      windowDays: PROJECTION_WINDOW_DAYS,
    });
    invalidateRecurringSideEffects();
    setEditingGroup(null);
    setRecurringKey((k) => k + 1);
  };

  const handleRecurringApplied = (result) => {
    if (result.applied > 0) invalidateRecurringSideEffects();
  };

  // ---------- Render ----------
  return (
    <div className="min-h-screen app-bg">
      <TopBar pageName="Transactions" />

      {/* Main content */}
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {/* Page header */}
        <PageHeader className="mb-6" eyebrow={periodLabel} title="Transactions">
          <div className="flex shrink-0 gap-2 sm:gap-3 mobile:hidden">
            <button
              type="button"
              title="Recurring"
              aria-pressed={showRecurringPanel}
              onClick={() => setShowRecurringPanel((v) => !v)}
              className={`hidden items-center gap-2 rounded-xl border px-2.5 py-2 text-sm font-medium shadow-sm transition-all focus:outline-none focus:ring-2 focus:ring-violet-500 focus:ring-offset-2 sm:flex sm:px-5 sm:py-2.5 ${
                showRecurringPanel
                  ? 'border-violet-300 bg-violet-500 text-white shadow-md shadow-violet-200/50 dark:shadow-none'
                  : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 hover:shadow-md dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700'
              }`}
            >
              <RecurringIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Recurring</span>
            </button>
            <button
              type="button"
              title="Quick"
              onClick={openQuickModal}
              className={`hidden items-center gap-2 rounded-xl border px-2.5 py-2 text-sm font-medium transition-all focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-2 dark:focus:ring-offset-stone-900 sm:flex sm:px-5 sm:py-2.5 ${accentToneClasses()}`}
            >
              <QuickIcon className="h-4 w-4" />
              <span className="hidden sm:inline">Quick</span>
            </button>
            <button
              type="button"
              title="New Transaction"
              onClick={() => setShowCreateModal(true)}
              className="flex items-center gap-2 rounded-xl bg-amber-500 px-2.5 py-2 text-sm font-semibold text-stone-950 shadow-md shadow-amber-200/50 dark:shadow-none dark:hover:shadow-none transition-all hover:bg-amber-600 hover:shadow-lg hover:shadow-amber-200/50 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 active:scale-[0.98] sm:px-5 sm:py-2.5"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
              </svg>
              <span>New Transaction</span>
            </button>
          </div>
        </PageHeader>

        {/* Recurring panel */}
        {showRecurringPanel && (
          <div className="animate-fade-in mb-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">Recurring Transactions</h2>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowRecurringForm(true)}
                  className="flex items-center gap-2 rounded-xl bg-violet-500 px-4 py-2 text-sm font-semibold text-white shadow-md transition-all hover:bg-violet-600 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-violet-500 focus:ring-offset-2 active:scale-[0.98]"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
                  </svg>
                  New Recurring
                </button>
                <button
                  type="button"
                  onClick={() => setShowGroupForm(true)}
                  className="flex items-center gap-2 rounded-xl border border-violet-300 bg-white px-4 py-2 text-sm font-semibold text-violet-600 shadow-sm transition-all hover:bg-violet-50 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-violet-500 focus:ring-offset-2 active:scale-[0.98] dark:border-violet-700 dark:bg-stone-800 dark:text-violet-400 dark:hover:bg-stone-700"
                >
                  <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2.5} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 12h16.5m-16.5 3.75h16.5M3.75 19.5h16.5M5.625 4.5h12.75a1.875 1.875 0 010 3.75H5.625a1.875 1.875 0 010-3.75z" />
                  </svg>
                  New Group
                </button>
              </div>
            </div>
            <UpcomingRecurring
              key={recurringKey}
              onApplied={handleRecurringApplied}
              onEdit={handleEditTemplate}
              onEditGroup={handleEditGroup}
              onMutated={invalidateRecurringSideEffects}
            />
          </div>
        )}

        {/* All / Pending status switch */}
        <nav aria-label="Transaction status" className="mb-4 flex flex-wrap items-center gap-3">
          <div className="inline-flex rounded-xl border border-stone-200 bg-stone-100/70 p-1 dark:border-stone-700 dark:bg-stone-800">
            {[
              { key: 'all', label: 'All', to: '/app/transactions', active: !queue },
              { key: 'pending', label: 'Pending', to: '/app/transactions?status=pending', active: reviewPending },
              // Shown only when email ingest has produced something to review.
              (importedCount > 0 || reviewImported) && {
                key: 'imported', label: 'Imported', to: '/app/transactions?review=imported', active: reviewImported,
              },
            // The active tab is light in dark mode, so its count keeps the light colors.
            ].filter(Boolean).map((tab) => (
              <Link
                key={tab.key}
                to={tab.to}
                aria-current={tab.active ? 'page' : undefined}
                className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-4 text-sm font-medium transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  tab.active
                    ? 'bg-stone-900 text-stone-50 shadow-sm dark:bg-stone-100 dark:text-stone-900'
                    : 'text-stone-600 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100'
                }`}
              >
                {tab.label}
                {tab.key === 'pending' && pendingCount > 0 && (
                  <span className={`rounded-full bg-amber-100 px-1.5 text-[11px] font-bold text-amber-800 ${tab.active ? '' : 'dark:bg-amber-900/50 dark:text-amber-300'}`}>
                    {pendingCount > 99 ? '99+' : pendingCount}
                  </span>
                )}
                {tab.key === 'imported' && importedCount > 0 && (
                  <span className={`rounded-full bg-sky-100 px-1.5 text-[11px] font-bold text-sky-800 ${tab.active ? '' : 'dark:bg-sky-900/50 dark:text-sky-300'}`}>
                    {importedCount > 99 ? '99+' : importedCount}
                  </span>
                )}
              </Link>
            ))}
          </div>
          {queue && <span className="text-sm text-stone-500 dark:text-stone-400">All dates</span>}
          {reviewImported && unreviewedVisibleIds.length > 0 && (
            <button
              type="button"
              onClick={() => mgr.handleBulkMarkReviewed(unreviewedVisibleIds)}
              disabled={mgr.isBulkBusy}
              className={`ml-auto ${buttonClasses({ variant: 'secondary', size: 'sm' })}`}
            >
              {mgr.isBulkBusy ? 'Saving…' : `Mark all ${unreviewedVisibleIds.length} reviewed`}
            </button>
          )}
        </nav>
        {/* Period and filters. Stays mounted while a period loads, so a date
            being typed keeps its focus. */}
        {!queue && (
          <TransactionFilters
            categories={categories}
            accounts={accounts}
            filters={filters}
            onFiltersChange={setFilters}
            viewMode={viewMode}
            onViewModeChange={changeViewMode}
            monthIndex={viewMode === 'timeline' ? shownMonth : toMonthIndex(month, year)}
            years={availableYears}
            onPeriodChange={jumpTo}
            onToday={jumpToToday}
            dateRangeActive={range != null}
            scopeLabel={scopeLabel}
            resultCount={listShown ? filteredSorted.length : null}
            unavailable={listUnavailable}
          />
        )}

        {/* Error banner */}
        {loadError && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
            <span className="mr-1.5">⚠</span>{loadError}
          </div>
        )}

        {/* Loading skeleton */}
        {isLoading ? (
          <div className="space-y-3">
            {[...Array(viewMode === 'monthly' ? 5 : 10)].map((_, i) => (
              <div
                key={i}
                className="h-14 animate-pulse rounded-xl bg-stone-200/60 dark:bg-stone-700/60"
                style={{ animationDelay: `${i * 80}ms` }}
              />
            ))}
            {showYear && (
              <p className="pt-2 text-center text-sm text-stone-400 dark:text-stone-400">
                Loading all transactions for {year}…
              </p>
            )}
          </div>
        ) : listUnavailable ? (
          <DataUnavailable
            eyebrow={periodLabel}
            title="Transactions unavailable"
            message="Couldn't load transactions for this period. Nothing has been changed."
            onRetry={retryList}
            retrying={listFetching}
          />
        ) : (
          <TransactionList
            transactions={filteredSorted}
            groupedItems={groupedItems}
            expandedGroups={expandedGroups}
            onToggleGroupExpand={toggleGroupExpand}
            scrollKey={scrollKey}
            timeline={timeline}
            scrollToTransactionId={scrollTargetId}
            onEdit={mgr.setEditingTransaction}
            onDelete={mgr.setDeletingTransaction}
            sortColumn={mgr.sortColumn}
            sortDirection={mgr.sortDirection}
            onSort={mgr.handleSort}
            selectedIds={visibleSelectedIds}
            onToggleSelect={mgr.handleToggleSelect}
            onSelectAll={() => mgr.handleSelectAll(filteredSorted)}
            onClearSelection={() => mgr.handleSelectAll([])}
            pendingEdits={mgr.pendingEdits}
            onCellEdit={mgr.handleCellEdit}
            categories={categories}
            accounts={accounts}
            onConfirm={handleConfirmWithSplit}
            onMarkReviewed={mgr.handleMarkReviewed}
            onSkip={mgr.handleSkip}
            onRecalculate={handleRecalculate}
            onSplit={onSplitProp}
            splitTransactionIds={splitTransactionIds}
            onConfirmAll={handleConfirmAll}
            onSkipAll={handleSkipAll}
            onEditAll={handleEditAll}
            onDeleteAll={handleDeleteAll}
            emptyMessage={
              reviewPending ? 'No pending transactions to review.'
                : reviewImported ? 'Nothing to review. Imported transactions stay here until you edit them or mark them reviewed.'
                : showYear
                ? `No transactions for ${year}.`
                : undefined
            }
          />
        )}

        {/* Pending edits save bar */}
        {mgr.pendingEdits.size > 0 && (
          <div className="sticky bottom-4 z-10 mx-auto mt-4 max-w-5xl animate-fade-in-up sm:bottom-16">
            <div className="flex flex-col gap-3 rounded-2xl border border-amber-300/60 bg-amber-50 px-4 py-3 shadow-lg shadow-amber-100/50 sm:flex-row sm:items-center sm:justify-between sm:px-5 dark:border-amber-700/60 dark:bg-amber-950 dark:shadow-none">
              <span className="text-sm font-medium text-amber-800 dark:text-amber-300">
                {mgr.pendingEdits.size} unsaved change{mgr.pendingEdits.size !== 1 ? 's' : ''}
              </span>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={mgr.handleDiscardEdits}
                  disabled={mgr.isSavingEdits}
                  className="rounded-xl border border-stone-200 bg-white px-4 py-2 text-sm font-medium text-stone-600 shadow-sm transition-all hover:bg-stone-50 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={mgr.handleSaveAllEdits}
                  disabled={mgr.isSavingEdits}
                  className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-stone-950 shadow-md shadow-amber-200/50 dark:shadow-none dark:hover:shadow-none transition-all hover:bg-amber-600 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-amber-500 active:scale-[0.98] disabled:opacity-50"
                >
                  {mgr.isSavingEdits ? 'Saving…' : 'Save All'}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Bulk action bar (direct child so it stays sticky while scrolling the list) */}
        <BulkActionBar
          selectedCount={visibleSelectedIds.size}
          categories={categories}
          onRecategorize={(categoryId) => mgr.handleBulkRecategorize(categoryId, visibleSelectedIds)}
          onDelete={() => mgr.handleBulkDelete(visibleSelectedIds)}
          onDeselectAll={() => mgr.handleSelectAll([])}
          isBusy={mgr.isBulkBusy}
          hasNonPosted={hasNonPostedSelected}
          onBulkConfirm={() => mgr.handleBulkConfirm(visibleSelectedIds)}
          onBulkSkip={() => mgr.handleBulkSkip(visibleSelectedIds)}
          hasNeedsReview={hasNeedsReviewSelected}
          onBulkMarkReviewed={() => mgr.handleBulkMarkReviewed(visibleSelectedIds)}
          />
      </div>

      {/* Create modal */}
      {showCreateModal && (
        <Modal title="New Transaction" onClose={() => setShowCreateModal(false)}>
          <TransactionForm
            categories={categories}
            accounts={accounts}
            onSubmit={handleCreate}
            onSubmitTransfer={handleCreateTransfer}
            onSubmitAsymmetricTransfer={handleCreateAsymmetricTransfer}
            onSubmitLinkedTransfer={handleCreateLinkedTransfer}
            onSubmitAdjustment={handleCreateAdjustment}
            onCancel={() => setShowCreateModal(false)}
            partnership={partnership}
            favoriteAccountIds={favoriteAccountIds}
          />
        </Modal>
      )}

      {/* Quick create modal */}
      {showQuickModal && (
        <Modal
          title={selectedQuickTemplate ? `Quick: ${selectedQuickTemplate.label}` : 'Quick Transactions'}
          onClose={() => {
            setShowQuickModal(false);
            setSelectedQuickTemplate(null);
            setQuickError('');
          }}
        >
          {selectedQuickTemplate ? (
            <form onSubmit={handleQuickSubmit} className="space-y-4">
              {quickError && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
                  {quickError}
                </div>
              )}

              <div className="rounded-xl border border-stone-200/60 bg-stone-50/60 px-3 py-2 dark:border-stone-700 dark:bg-stone-900/40">
                <p className="text-sm font-semibold text-stone-800 dark:text-stone-200">{selectedQuickTemplate.description}</p>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  {selectedQuickTemplate.payee || 'No payee'}
                </p>
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-stone-700 dark:text-stone-300">Amount ($)</label>
                <AmountInput
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={quickAmount}
                  onChange={(e) => setQuickAmount(e.target.value)}
                  onAmountChange={setQuickAmount}
                  calculatorLabel="Quick transaction amount"
                  disabled={quickSaving}
                  autoFocus
                  className="w-full rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm text-stone-900 shadow-sm transition-all focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                />
              </div>

              <div>
                <label className="mb-1 block text-sm font-medium text-stone-700 dark:text-stone-300">Date</label>
                <input
                  type="date"
                  value={quickDate}
                  onChange={(e) => setQuickDate(e.target.value)}
                  className="w-full rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-sm text-stone-900 shadow-sm transition-all focus:border-emerald-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                />
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedQuickTemplate(null);
                    setQuickAmount('');
                    setQuickError('');
                  }}
                  className="rounded-xl border border-stone-200 bg-white px-4 py-2 text-sm font-medium text-stone-600 shadow-sm transition-all hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
                >
                  Back
                </button>
                <button
                  type="submit"
                  disabled={quickSaving}
                  className="rounded-xl bg-emerald-500 px-4 py-2 text-sm font-semibold text-white shadow-md transition-all hover:bg-emerald-600 disabled:opacity-50"
                >
                  {quickSaving ? 'Posting…' : 'Post'}
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-3">
              {quickTemplates.length === 0 ? (
                <p className="rounded-xl border border-dashed border-stone-200 px-3 py-3 text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
                  No quick templates configured yet. Add them in Settings.
                </p>
              ) : (
                quickTemplates.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => {
                      setSelectedQuickTemplate(tpl);
                      setQuickError('');
                    }}
                    className="w-full rounded-xl border border-stone-200/60 bg-white px-4 py-3 text-left shadow-sm transition-all hover:border-emerald-300 hover:bg-emerald-50/60 dark:border-stone-700 dark:bg-stone-900/40 dark:hover:border-emerald-700 dark:hover:bg-stone-800"
                  >
                    <p className="text-sm font-semibold text-stone-800 dark:text-stone-200">{tpl.label}</p>
                    <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">
                      {tpl.description}
                      {tpl.payee ? ` · ${tpl.payee}` : ''}
                    </p>
                  </button>
                ))
              )}
            </div>
          )}
        </Modal>
      )}

      {/* Edit modal */}
      {mgr.editingTransaction && (
        <Modal title="Edit Transaction" onClose={() => mgr.setEditingTransaction(null)}>
          <TransactionForm
            key={mgr.editingTransaction.id}
            categories={categories}
            accounts={accounts}
            initialValues={mgr.editingTransaction}
            onSubmit={handleUpdateWithSplit}
            onSubmitTransfer={mgr.handleUpdateTransfer}
            onSubmitAsymmetricTransfer={mgr.handleUpdateAsymmetricTransfer}
            onSubmitLinkedTransfer={handleUpdateLinkedTransferWithSplit}
            onSubmitAdjustment={mgr.handleUpdateAdjustment}
            onCancel={() => mgr.setEditingTransaction(null)}
            isEditing
            partnership={partnership}
            hasSplit={splitTransactionIds.has(mgr.editingTransaction.id)}
            {...transferEditProps(mgr.editingTransaction, transactions)}
            favoriteAccountIds={favoriteAccountIds}
          />
        </Modal>
      )}

      {/* Confirm delete */}
      {mgr.deletingTransaction && (
        <ConfirmDeleteModal
          transaction={mgr.deletingTransaction}
          onConfirm={mgr.handleDeleteConfirm}
          onCancel={() => mgr.setDeletingTransaction(null)}
          isDeleting={!!mgr.isDeletingId}
        />
      )}

      {/* Create recurring modal */}
      {showRecurringForm && (
        <Modal title="New Recurring Transaction" onClose={() => setShowRecurringForm(false)}>
          <RecurringForm
            categories={categories}
            accounts={accounts}
            onSubmit={handleCreateRecurring}
            onCancel={() => setShowRecurringForm(false)}
            partnership={partnership}
            partnerEmail={partnerEmail}
          />
        </Modal>
      )}

      {/* Edit recurring modal */}
      {editingTemplate && (
        <Modal title="Edit Recurring Transaction" onClose={() => setEditingTemplate(null)}>
          <RecurringForm
            key={editingTemplate.id}
            categories={categories}
            accounts={accounts}
            initialValues={editingTemplate}
            onSubmit={handleUpdateRecurring}
            onCancel={() => setEditingTemplate(null)}
            isEditing
            partnership={partnership}
            partnerEmail={partnerEmail}
          />
        </Modal>
      )}

      {/* Create recurring group modal */}
      {showGroupForm && (
        <Modal title="New Recurring Group" onClose={() => setShowGroupForm(false)} wide>
          <RecurringGroupForm
            categories={categories}
            accounts={accounts}
            onSubmit={handleCreateGroup}
            onCancel={() => setShowGroupForm(false)}
          />
        </Modal>
      )}

      {/* Edit recurring group modal */}
      {editingGroup && (
        <Modal title="Edit Recurring Group" onClose={() => setEditingGroup(null)} wide>
          <RecurringGroupForm
            key={editingGroup.id}
            categories={categories}
            accounts={accounts}
            initialValues={editingGroup}
            onSubmit={handleUpdateGroup}
            onCancel={() => setEditingGroup(null)}
            isEditing
          />
        </Modal>
      )}

      {/* Bulk edit group modal */}
      {bulkEditGroup && (
        <BulkEditModal
          transactions={bulkEditGroup}
          categories={categories}
          onSubmit={handleBulkEditSubmit}
          onCancel={() => setBulkEditGroup(null)}
        />
      )}

      {/* Delete group confirmation */}
      {deletingGroup && (
        <Modal title="Delete Group" onClose={() => setDeletingGroup(null)}>
          <p className="mb-2 text-base text-stone-700 dark:text-stone-300">
            Are you sure you want to delete all{' '}
            <span className="font-semibold text-stone-900 dark:text-stone-100">
              {deletingGroup.length} transactions
            </span>{' '}
            in this group?
          </p>
          <p className="mb-6 text-sm text-stone-500 dark:text-stone-400">
            This action cannot be undone.
          </p>
          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setDeletingGroup(null)}
              className="rounded-xl border border-stone-200 bg-white px-5 py-2.5 text-sm font-medium text-stone-600 shadow-sm transition-all hover:bg-stone-50 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleDeleteGroupConfirm}
              disabled={isDeletingGroup}
              className="rounded-xl bg-red-500 px-5 py-2.5 text-sm font-semibold text-white shadow-md transition-all hover:bg-red-600 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-red-500 focus:ring-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isDeletingGroup ? 'Deleting…' : 'Delete All'}
            </button>
          </div>
        </Modal>
      )}

      {/* Split transaction modal */}
      {splittingTransaction && partnership && currentUser && (
        <Modal title="Split Expense" onClose={() => setSplittingTransaction(null)}>
          <SplitExpenseForm
            currentUserId={currentUser.id}
            partnerId={partnerId}
            partnerEmail={partnerEmail}
            loading={splitLoading}
            initialDescription={splittingTransaction.description || splittingTransaction.payee || ''}
            initialAmount={(Math.abs(splittingTransaction.amount) / 100).toFixed(2)}
            initialDate={splittingTransaction.transaction_date}
            onSubmit={async (formData) => {
              setSplitLoading(true);
              try {
                const existing = await getSplitByTransaction(splittingTransaction.id);
                if (existing) {
                  await deleteSplitExpense(existing.id, partnership.id);
                }
                await createSplitExpense({
                  partnershipId: partnership.id,
                  description: formData.description,
                  totalAmount: formData.totalAmount,
                  payerShare: formData.payerShare,
                  partnerShare: formData.partnerShare,
                  paidByUserId: formData.paidByUserId,
                  transactionId: splittingTransaction.id,
                  expenseDate: formData.expenseDate,
                });
                setSplitTransactionIds((prev) => new Set([...prev, splittingTransaction.id]));
                setSplittingTransaction(null);
              } catch (err) {
                setMutationError(err?.message || 'Failed to split transaction.');
              } finally {
                // Also on failure: the old split may already be deleted.
                invalidateSplitExpenses();
                setSplitLoading(false);
              }
            }}
            onCancel={() => setSplittingTransaction(null)}
          />
        </Modal>
      )}

    </div>
  );
}
