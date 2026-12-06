import { useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import AccountForm from '../components/accounts/AccountForm';
import AccountList from '../components/accounts/AccountList';
import NetWorthSummary from '../components/accounts/NetWorthSummary';
// Phase 5: defer recharts-bound chart until Cashflow tab is opened.
const CashflowChart = lazy(() => import('../components/accounts/CashflowChart'));
const HomeTab = lazy(() => import('../components/home/HomeTab'));
import AvailableToSpend from '../components/accounts/AvailableToSpend';
import UpcomingTransactions from '../components/accounts/UpcomingTransactions';
import TestTransactions from '../components/accounts/TestTransactions';
import CashflowSummary from '../components/accounts/CashflowSummary';
import CashflowAccountSetup from '../components/accounts/CashflowAccountSetup';
import Modal from '../components/common/Modal';
import TopBar from '../components/common/TopBar';
import PageHeader from '../components/common/PageHeader';
import usePageActions from '../hooks/usePageActions';
import useSessionState from '../hooks/useSessionState';
import {
  createAccountOffline as createAccount,
  updateAccountOffline as updateAccount,
  deleteAccountOffline as deleteAccount,
  closeAccountOffline as closeAccount,
  reopenAccountOffline as reopenAccount,
  pauseRecurringTemplateOffline as pauseTemplate,
  resumeRecurringTemplateOffline as resumeTemplate,
  getTemplatesForAccountOffline as getTemplatesForAccount,
  setUserPreferenceOffline,
} from '../services/offlineAware';
import {
  useAccountBalances,
  useNetWorthHistory,
  useMaxProjectedDate,
  useUserPreference,
  useRecurringTemplates,
} from '../hooks/queries';
import useCashflowScenario, { toEngineItems } from '../hooks/useCashflowScenario';
import { getFavoriteAccountIds, setFavoriteAccountIds } from '../services/accounts';
import { generateProjectedTransactions, PROJECTION_WINDOW_DAYS } from '../services/recurring';
import { itemLegs, itemSettlementInfo, settlementPayer } from '../utils/cashflowScenario';
import { toDateString, maskAccountName } from '../utils/helpers';
import { buildTemplateLookup } from '../utils/transactionGrouping';
import { isQueryUnavailable } from '../utils/queryState';
import { HOME_TRACKING_KEY, normalizeHomeTracking } from '../utils/homeTracking';
import DataUnavailable from '../components/common/DataUnavailable';

const CASHFLOW_SETTINGS_KEY = 'cashflow_settings';
const EMPTY_SETTINGS = { roles: {}, cushion: 0 };

function SectionToggle({ open, onToggle, title, badge, icon }) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className={`flex w-full items-center justify-between border border-stone-200/60 bg-stone-50/60 px-4 py-3 text-left transition-colors hover:bg-stone-100/60 dark:border-stone-700/60 dark:bg-stone-800/40 dark:hover:bg-stone-700/40 ${open ? 'rounded-t-xl' : 'rounded-xl'}`}
    >
      <div className="flex items-center gap-2">
        {icon}
        <span className="text-sm font-semibold text-stone-700 dark:text-stone-200">{title}</span>
        {badge}
      </div>
      <svg className={`h-4 w-4 text-stone-400 transition-transform ${open ? 'rotate-180' : ''}`} fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
      </svg>
    </button>
  );
}

// ================================================
// AccountsPage
// ================================================
export default function AccountsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  // Section tab: 'overview' | 'cashflow' | 'home'
  const [activeSection, setActiveSection] = useSessionState('accountsActiveSection', 'overview');
  const isHome = activeSection === 'home';
  // Home tab dialogs live here so the mobile page actions can open them.
  const [homeDialog, setHomeDialog] = useState(null);
  const homeQuery = useUserPreference(HOME_TRACKING_KEY, { enabled: isHome });
  const hasHome = normalizeHomeTracking(homeQuery.data).homes.length > 0;

  const [favoriteAccountIds, setFavoriteAccountIdsState] = useState([]);
  const [mutationError, setMutationError] = useState('');

  // Modal state
  const [showManagerModal, setShowManagerModal] = useState(false);

  // Projected-to-date — default to today + 30 days. We keep a separate
  // debounced value that drives the queries so typing into the date picker
  // doesn't refetch on every keystroke.
  const defaultProjectedDate = useMemo(() => {
    // Local calendar parts (not UTC) so the default is not a day off near midnight.
    const d = new Date();
    d.setDate(d.getDate() + 30);
    return toDateString(d);
  }, []);
  const [projectedToDate, setProjectedToDate] = useState(defaultProjectedDate);
  const [debouncedProjectedToDate, setDebouncedProjectedToDate] = useState(defaultProjectedDate);
  const debounceRef = useRef(null);

  // Cashflow state
  const [cashflowAccountIds, setCashflowAccountIds] = useSessionState('cashflowAccountIds', []);

  // Playground state lives here (and in sessionStorage) so items survive
  // collapsing the panel, switching tabs, and in-app navigation.
  const [playgroundItems, setPlaygroundItems] = useSessionState('cashflowPlaygroundItems', []);
  const [showPlayground, setShowPlayground] = useSessionState('cashflowShowPlayground', false);
  const [showSetup, setShowSetup] = useSessionState('cashflowShowSetup', false);
  const [cashflowRange, setCashflowRange] = useSessionState('cashflowRange', '3m');

  // Account roles + safety cushion (global, saved as a user preference).
  const settingsQuery = useUserPreference(CASHFLOW_SETTINGS_KEY);
  const [pendingSettings, setPendingSettings] = useState(null);
  const cashflowSettings = pendingSettings ?? { ...EMPTY_SETTINGS, ...(settingsQuery.data || {}) };

  // ── react-query data ─────────────────────────────────────────────────────
  const balancesQuery = useAccountBalances({ projectedToDate: debouncedProjectedToDate });
  const nwQuery = useNetWorthHistory({ projectedToDate: debouncedProjectedToDate });
  const maxDateQuery = useMaxProjectedDate();

  const accounts = useMemo(() => balancesQuery.data ?? [], [balancesQuery.data]);
  const isLoading = balancesQuery.isLoading;
  const chartData = nwQuery.data?.history ?? nwQuery.data ?? [];
  const projectedChartData = nwQuery.data?.projectedFuture ?? [];
  const chartLoading = nwQuery.isLoading;
  const maxProjectedDate = maxDateQuery.data ?? null;

  const cashflow = useCashflowScenario({
    accounts,
    chartAccountIds: cashflowAccountIds,
    items: playgroundItems,
    settings: cashflowSettings,
    range: cashflowRange,
    projectedToDate: debouncedProjectedToDate,
    enabled: activeSection === 'cashflow',
  });
  const scenarioResult = cashflow.result;
  const openAccounts = useMemo(() => accounts.filter((a) => !a.closed_at), [accounts]);
  const accountById = useMemo(() => Object.fromEntries(accounts.map((a) => [a.id, a])), [accounts]);
  // Recurring groups let the upcoming list collapse a group's children like the
  // Transactions page does. Optional: without it, rows still group by payee.
  const recurringQuery = useRecurringTemplates({ enabled: activeSection === 'cashflow' });
  const templateLookup = useMemo(
    () => buildTemplateLookup(recurringQuery.data ?? []),
    [recurringQuery.data],
  );
  const hasEnabledItems = playgroundItems.some((i) => i.enabled !== false && parseFloat(i.amount) > 0);

  const unsetCards = useMemo(
    () => openAccounts.filter((a) => cashflow.roles[a.id] === 'card' && !settlementPayer(a, accountById)),
    [openAccounts, cashflow.roles, accountById],
  );

  const settlementInfo = useMemo(() => {
    const info = {};
    const settlements = scenarioResult?.scenario.settlements ?? [];
    for (const item of toEngineItems(playgroundItems)) {
      const result = itemSettlementInfo(item, accountById, settlements);
      if (result) info[item.id] = result;
    }
    return info;
  }, [playgroundItems, accountById, scenarioResult]);

  // Upcoming list: real rows for the chart accounts, with placeholder card
  // payments annotated, plus forecast-only rows for test items and generated
  // statement payments.
  const upcomingRows = useMemo(() => {
    const todayStr = cashflow.todayStr;
    const settlements = scenarioResult?.scenario.settlements ?? [];
    const replacedByGroup = new Map();
    for (const s of settlements) {
      s.replaced.forEach((r, i) => {
        const tx = cashflow.upcoming.find((t) => t.id === r.id);
        if (tx?.transfer_group_id) replacedByGroup.set(tx.transfer_group_id, i === 0 ? s.amount : 0);
      });
    }
    const real = cashflow.upcoming
      .filter((tx) => cashflowAccountIds.includes(tx.account_id))
      .map((tx) => (replacedByGroup.has(tx.transfer_group_id)
        ? { ...tx, _replacedWith: replacedByGroup.get(tx.transfer_group_id) }
        : tx));

    const nameOf = (id) => ({ id, name: accountById[id]?.name || 'Account' });
    const synthetic = [];
    for (const leg of itemLegs(toEngineItems(playgroundItems), accountById)) {
      if (leg.date < todayStr || (leg.transfer && !leg.out)) continue;
      const item = playgroundItems.find((i) => i.id === leg.itemId);
      const to = leg.transfer ? accountById[item?.toAccountId]?.name : null;
      synthetic.push({
        id: `test-${leg.itemId}`,
        transaction_date: leg.date,
        description: `${item?.description || (leg.transfer ? 'Transfer' : 'Test item')}${to ? ` → ${maskAccountName(to)}` : ''}`,
        amount: leg.amount,
        is_income: !leg.out,
        account_id: leg.accountId,
        accounts: nameOf(leg.accountId),
        _synthetic: 'hypothetical',
      });
    }
    for (const s of settlements) {
      if (s.replaced.length || s.amount <= 0 || s.paymentDate < todayStr) continue;
      synthetic.push({
        id: `settle-${s.cardId}-${s.closeDate}`,
        transaction_date: s.paymentDate,
        description: `${maskAccountName(accountById[s.cardId]?.name || 'Card')} statement payment`,
        amount: s.amount,
        is_income: false,
        account_id: s.payerId,
        accounts: nameOf(s.payerId),
        _synthetic: 'settlement',
      });
    }
    return [...real, ...synthetic].sort((a, b) => a.transaction_date.localeCompare(b.transaction_date));
  }, [cashflow.upcoming, cashflow.todayStr, cashflowAccountIds, scenarioResult, playgroundItems, accountById]);

  async function saveCashflowSettings(next) {
    setPendingSettings(next);
    try {
      await setUserPreferenceOffline(CASHFLOW_SETTINGS_KEY, next);
      // Saved and the preference query is invalidated; read from it again.
      setPendingSettings(null);
    } catch (err) {
      setMutationError(err?.message || 'Failed to save cashflow settings.');
    }
  }

  function handleRoleChange(accountId, role) {
    saveCashflowSettings({ ...cashflowSettings, roles: { ...cashflowSettings.roles, [accountId]: role } });
  }

  function handleCushionChange(cents) {
    saveCashflowSettings({ ...cashflowSettings, cushion: cents });
  }

  // Both sections are built on account balances; without them, show
  // "unavailable" instead of a $0 net worth and "No accounts yet".
  // The Home tab does not use balances, so it is never blocked by them.
  const balancesUnavailable = !isHome && isQueryUnavailable(balancesQuery);
  const loadError =
    mutationError ||
    (balancesUnavailable || isHome ? '' : balancesQuery.error?.message) ||
    (isHome ? '' : nwQuery.error?.message) ||
    (activeSection === 'cashflow' ? cashflow.error?.message : '') ||
    '';

  // Favorite account ids — not yet in react-query (single user pref). Loaded once.
  useEffect(() => {
    let cancelled = false;
    getFavoriteAccountIds()
      .then((ids) => { if (!cancelled) setFavoriteAccountIdsState(ids); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => { document.title = 'Budget App | Accounts'; }, []);

  function handleCashflowAccountToggle(id) {
    setCashflowAccountIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      return next;
    });
  }

  function handleProjectedToDateChange(e) {
    const val = e.target.value || null;
    setProjectedToDate(val);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      setDebouncedProjectedToDate(val);
    }, 400);
  }

  // ---------- CRUD (mutations rely on bridge invalidation) ----------
  async function handleManageSubmit(values) {
    try {
      if (values.id) {
        const { id, ...updates } = values;
        await updateAccount(id, updates);
        // Statement payments follow the card's cycle; refresh them in the
        // background (online only — generation is skipped offline anyway).
        if (updates.type === 'credit_card' && navigator.onLine) {
          generateProjectedTransactions({ windowDays: PROJECTION_WINDOW_DAYS })
            .then(() => queryClient.invalidateQueries({ queryKey: ['transactions'], refetchType: 'active' }))
            .catch((err) => console.error('Failed to refresh statement payments:', err));
        }
      } else {
        await createAccount(values);
      }
      setShowManagerModal(false);
    } catch (err) {
      setMutationError(err?.message || 'Failed to save account.');
    }
  }

  async function handleToggleFavorite(id) {
    const next = favoriteAccountIds.includes(id)
      ? favoriteAccountIds.filter((fid) => fid !== id)
      : [...favoriteAccountIds, id];
    setFavoriteAccountIdsState(next);
    await setFavoriteAccountIds(next).catch(() => {});
  }

  async function handleManageDelete(id) {
    try {
      await deleteAccount(id);
      setShowManagerModal(false);
    } catch (err) {
      setMutationError(err?.message || 'Failed to delete account.');
    }
  }

  async function handleManageClose(id, closedAt) {
    try {
      // Pause linked recurring templates
      const templates = await getTemplatesForAccount(id);
      for (const t of templates) {
        if (!t.is_paused) await pauseTemplate(t.id);
      }
      await closeAccount(id, closedAt);
      setShowManagerModal(false);
    } catch (err) {
      setMutationError(err?.message || 'Failed to close account.');
    }
  }

  async function handleManageReopen(id) {
    try {
      // Resume paused recurring templates linked to this account
      const templates = await getTemplatesForAccount(id);
      for (const t of templates) {
        if (t.is_paused) await resumeTemplate(t.id);
      }
      await reopenAccount(id);
      setShowManagerModal(false);
    } catch (err) {
      setMutationError(err?.message || 'Failed to reopen account.');
    }
  }

  function handleViewTransactions(accountId) {
    navigate(`/app/transactions?account=${accountId}`);
  }

  // ---------- Computed ----------
  const totalAssets = accounts.filter((a) => a.is_asset).reduce((sum, a) => sum + a.balance, 0);
  const totalLiabilities = accounts.filter((a) => !a.is_asset).reduce((sum, a) => sum + a.balance, 0);
  const netWorth = totalAssets - totalLiabilities;

  const projectedTotalAssets = accounts.filter((a) => a.is_asset).reduce((sum, a) => sum + (a.projected_balance ?? a.balance), 0);
  const projectedTotalLiabilities = accounts.filter((a) => !a.is_asset).reduce((sum, a) => sum + (a.projected_balance ?? a.balance), 0);
  const projectedNetWorth = projectedTotalAssets - projectedTotalLiabilities;

  // Detect negative asset account balances — may indicate inverted imports
  // Exclude closed accounts from this warning
  const negativeAssets = accounts.filter((a) => a.is_asset && a.balance < 0 && !a.closed_at);
  const hasNegativeAssets = negativeAssets.length > 0;

  const homeIcon = (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="m2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25" />
    </svg>
  );
  const homeActions = hasHome
    ? [
        { id: 'edit-home', label: 'Edit home', variant: 'secondary', icon: homeIcon, onSelect: () => setHomeDialog('setup') },
        {
          id: 'add-valuation',
          label: 'Add valuation',
          variant: 'primary',
          icon: (
            <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          ),
          onSelect: () => setHomeDialog('valuation'),
        },
      ]
    : [{ id: 'track-home', label: 'Track your home', variant: 'primary', icon: homeIcon, onSelect: () => setHomeDialog('setup') }];

  // Mobile action bar (desktop keeps the header button).
  usePageActions(isHome ? homeActions : [
    {
      id: 'manage-accounts',
      label: 'Manage accounts',
      variant: 'primary',
      icon: (
        <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
        </svg>
      ),
      onSelect: () => setShowManagerModal(true),
    },
  ]);

  // ---------- Render ----------
  return (
    <div className="min-h-screen app-bg">
      <TopBar pageName="Accounts" />

      {/* Main content */}
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        {/* Page header */}
        <PageHeader eyebrow="Net worth & cashflow" title="Accounts">
          <div className="flex flex-col items-end gap-2">
            {!isHome && <button
              type="button"
              onClick={() => setShowManagerModal(true)}
              className="flex items-center gap-2 rounded-xl bg-amber-500 mobile:hidden px-5 py-2.5 text-sm font-semibold text-stone-950 transition-all hover:bg-amber-600 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 active:scale-[0.98]"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" d="M4 6h16M4 12h16M4 18h16" />
              </svg>
              Manage Accounts
            </button>}
            {!isHome && maxProjectedDate && (
              <div className="flex items-center gap-2">
                <label htmlFor="projected-to-date" className="text-sm font-medium text-stone-600 dark:text-stone-400 whitespace-nowrap">
                  Project to:
                </label>
                <input
                  id="projected-to-date"
                  type="date"
                  value={projectedToDate ?? ''}
                  min={(() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth()+1).padStart(2,'0')}-${String(n.getDate()).padStart(2,'0')}`; })()}
                  max={maxProjectedDate}
                  onChange={handleProjectedToDateChange}
                  className="rounded-lg border border-stone-200/80 bg-stone-50/80 px-3 py-1.5 text-sm text-stone-800 shadow-sm transition-colors focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/30 dark:border-stone-700/60 dark:bg-stone-800 dark:text-stone-200 dark:focus:border-amber-500"
                />
                {projectedToDate && projectedToDate !== maxProjectedDate && (
                  <button
                    type="button"
                    onClick={() => { setProjectedToDate(maxProjectedDate); setDebouncedProjectedToDate(maxProjectedDate); }}
                    className="text-xs font-medium text-stone-400 hover:text-amber-600 transition-colors dark:hover:text-amber-400"
                  >
                    Reset to max
                  </button>
                )}
              </div>
            )}
          </div>
        </PageHeader>

        {/* Error banner */}
        {loadError && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
            <span className="mr-1.5">⚠</span>{loadError}
          </div>
        )}

        {/* Section tabs */}
        <div className="mb-6 inline-flex rounded-xl border border-stone-200/60 bg-stone-50 p-1 shadow-sm dark:border-stone-700/60 dark:bg-stone-700/30">
          {[
            { key: 'overview', label: 'Overview' },
            { key: 'cashflow', label: 'Cashflow' },
            { key: 'home', label: 'Home' },
          ].map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveSection(tab.key)}
              className={`rounded-lg px-4 py-2 text-sm font-medium transition-all ${
                activeSection === tab.key
                  ? 'bg-stone-900 text-stone-50 shadow-sm dark:bg-stone-100 dark:text-stone-900'
                  : 'text-stone-600 hover:bg-white dark:text-stone-400 dark:hover:bg-stone-600'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {balancesUnavailable && (
          <DataUnavailable
            eyebrow="Accounts"
            title="Balances unavailable"
            message="Couldn't load your accounts and balances, so no totals are shown."
            onRetry={() => balancesQuery.refetch()}
            retrying={balancesQuery.isFetching}
          />
        )}

        {/* ════════════════ Overview section ════════════════ */}
        {!balancesUnavailable && activeSection === 'overview' && (
          <>
            {/* Net Worth Summary */}
            <div className="mb-6">
              <NetWorthSummary
                netWorth={netWorth}
                totalAssets={totalAssets}
                totalLiabilities={totalLiabilities}
                projectedNetWorth={projectedNetWorth}
                isLoading={isLoading}
                chartData={chartData}
                projectedChartData={projectedChartData}
                chartLoading={chartLoading}
              />
            </div>

            {/* Negative asset balance warning */}
            {!isLoading && hasNegativeAssets && (
              <div className="mb-6 flex items-start gap-3 rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 dark:border-orange-800 dark:bg-orange-950">
                <svg className="mt-0.5 h-5 w-5 flex-shrink-0 text-orange-500" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
                </svg>
                <div>
                  <p className="text-sm font-medium text-orange-800 dark:text-orange-300">
                    {negativeAssets.length === 1
                      ? `"${maskAccountName(negativeAssets[0].name)}" has a negative balance`
                      : `${negativeAssets.length} asset accounts have negative balances`}
                  </p>
                  <p className="mt-1 text-xs text-orange-700 dark:text-orange-400">
                    Asset accounts with negative balances may indicate that imported transactions have income/expense reversed.
                    Review the transactions on {negativeAssets.length === 1 ? 'this account' : 'these accounts'} and consider re-importing with corrected column mapping.
                  </p>
                </div>
              </div>
            )}

            {/* Loading skeleton */}
            {isLoading ? (
              <div className="space-y-3">
                {[...Array(3)].map((_, i) => (
                  <div
                    key={i}
                    className="h-16 animate-pulse rounded-xl bg-stone-200/60 dark:bg-stone-700/60"
                    style={{ animationDelay: `${i * 80}ms` }}
                  />
                ))}
              </div>
            ) : (
              <AccountList
                accounts={accounts}
                onViewTransactions={handleViewTransactions}
              />
            )}
          </>
        )}

        {/* ════════════════ Cashflow section ════════════════ */}
        {!balancesUnavailable && activeSection === 'cashflow' && (
          <>
            {/* Can I afford it? */}
            {scenarioResult && Object.values(scenarioResult.roles).includes('cash') && (
              <CashflowSummary
                summary={scenarioResult.summary}
                hasItems={hasEnabledItems}
                unsetCards={unsetCards}
                onCushionChange={handleCushionChange}
                onManageAccounts={() => setShowManagerModal(true)}
              />
            )}

            {/* Cashflow chart */}
            <Suspense
              fallback={
                <div className="h-80 animate-pulse rounded-2xl border border-stone-200/60 bg-white shadow-md shadow-stone-200/30 dark:border-stone-700/60 dark:bg-stone-800 dark:shadow-stone-900/50" />
              }
            >
              <CashflowChart
                accounts={accounts}
                selectableAccounts={openAccounts}
                chartAccountIds={cashflowAccountIds}
                onToggleAccount={handleCashflowAccountToggle}
                onToggleAll={() => {
                  const allIds = openAccounts.map((a) => a.id);
                  setCashflowAccountIds(
                    allIds.every((id) => cashflowAccountIds.includes(id)) ? [] : allIds,
                  );
                }}
                result={scenarioResult}
                hasItems={hasEnabledItems}
                todayStr={cashflow.todayStr}
                range={cashflowRange}
                onRangeChange={setCashflowRange}
                isLoading={cashflow.isLoading}
              />
            </Suspense>

            {/* ── Test Transactions (collapsible) ── */}
            <div className="mt-6">
              <SectionToggle
                open={showPlayground}
                onToggle={() => setShowPlayground((v) => !v)}
                title="Test Transactions"
                icon={(
                  <svg className="h-4 w-4 text-teal-500" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23-.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5" />
                  </svg>
                )}
                badge={playgroundItems.length > 0 && (
                  <span className="rounded-full bg-teal-100 px-2 py-0.5 text-xs font-semibold text-teal-700 dark:bg-teal-900/40 dark:text-teal-400">
                    {playgroundItems.filter((i) => i.enabled !== false).length}/{playgroundItems.length}
                  </span>
                )}
              />
              {showPlayground && (
                <div className="rounded-b-xl border border-t-0 border-stone-200/60 bg-white/60 px-4 pb-4 dark:border-stone-700/60 dark:bg-stone-800/30">
                  <TestTransactions
                    accounts={openAccounts}
                    items={playgroundItems}
                    onItemsChange={setPlaygroundItems}
                    settlementInfo={settlementInfo}
                  />
                </div>
              )}
            </div>

            {/* ── Account setup (collapsible) ── */}
            <div className="mt-3">
              <SectionToggle
                open={showSetup}
                onToggle={() => setShowSetup((v) => !v)}
                title="Account Setup"
                icon={(
                  <svg className="h-4 w-4 text-amber-500" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 6h9.75M10.5 6a1.5 1.5 0 11-3 0m3 0a1.5 1.5 0 10-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-9.75 0h9.75" />
                  </svg>
                )}
                badge={unsetCards.length > 0 && (
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-700 dark:bg-amber-900/40 dark:text-amber-400">
                    {unsetCards.length} card{unsetCards.length === 1 ? '' : 's'} to set up
                  </span>
                )}
              />
              {showSetup && (
                <div className="rounded-b-xl border border-t-0 border-stone-200/60 bg-white/60 px-4 pb-4 dark:border-stone-700/60 dark:bg-stone-800/30">
                  <CashflowAccountSetup
                    accounts={openAccounts}
                    roles={cashflow.roles}
                    onRoleChange={handleRoleChange}
                    onManageAccounts={() => setShowManagerModal(true)}
                  />
                </div>
              )}
            </div>

            {/* Per-account outlook */}
            {!isLoading && (
              <AvailableToSpend
                accounts={accounts}
                chartAccountIds={cashflowAccountIds}
                result={scenarioResult}
                todayStr={cashflow.todayStr}
              />
            )}

            {/* Upcoming transactions */}
            {cashflow.isLoading ? (
              <div className="mt-6 space-y-2">
                {[...Array(3)].map((_, i) => (
                  <div key={i} className="h-12 animate-pulse rounded-xl bg-stone-100 dark:bg-stone-700/50" />
                ))}
              </div>
            ) : (
              <UpcomingTransactions
                transactions={upcomingRows}
                templateLookup={templateLookup}
                onViewTransaction={(accountId) => navigate(`/app/transactions?account=${accountId}`)}
              />
            )}
          </>
        )}

        {/* ════════════════ Home section ════════════════ */}
        {isHome && (
          <Suspense fallback={<div className="h-48 animate-pulse rounded-2xl bg-stone-200/60 dark:bg-stone-700/60" />}>
            <HomeTab dialog={homeDialog} onDialogChange={setHomeDialog} />
          </Suspense>
        )}
      </div>

      {/* Manage accounts modal */}
      {showManagerModal && (
        <Modal title="Manage Accounts" onClose={() => setShowManagerModal(false)}>
          <AccountForm
            accounts={accounts}
            onSubmit={handleManageSubmit}
            onDelete={handleManageDelete}
            onClose={handleManageClose}
            onReopen={handleManageReopen}
            onCancel={() => setShowManagerModal(false)}
            favoriteAccountIds={favoriteAccountIds}
            onToggleFavorite={handleToggleFavorite}
          />
        </Modal>
      )}
    </div>
  );
}
