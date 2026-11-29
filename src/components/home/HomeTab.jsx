import { lazy, Suspense, useMemo, useState } from 'react';
import Button from '../common/Button';
import DataUnavailable from '../common/DataUnavailable';
import EmptyState from '../common/EmptyState';
import Modal from '../common/Modal';
import HomeSummary from './HomeSummary';
import HomeSetupForm from './HomeSetupForm';
import HomeHistory, { HomeEntryForm } from './HomeHistory';
import { useUserPreference } from '../../hooks/queries';
import { setUserPreferenceOffline } from '../../services/offlineAware';
import { buildHomeProjection } from '../../utils/amortization';
import {
  HOME_TRACKING_KEY,
  addListEntry,
  normalizeHomeTracking,
  parseMoneyInput,
  recordCosts,
  removeHome,
  removeListEntry,
  upsertHome,
} from '../../utils/homeTracking';
import { formatCurrency, getTodayString, maskAccountName } from '../../utils/helpers';
import { centsToField, formatDuration, formatMonth, panelClass, sectionLabelClass } from './homeFormat';

// Recharts stays out of the Accounts bundle until the Home tab renders a chart.
const MortgageChart = lazy(() => import('./MortgageChart'));

const WHAT_IF_MAX = 2_000_00; // $2,000/mo slider ceiling (cents)
const WHAT_IF_STEP = 25_00;

const HouseIcon = (
  <svg fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" d="m2.25 12 8.954-8.955c.44-.439 1.152-.439 1.591 0L21.75 12M4.5 9.75v10.125c0 .621.504 1.125 1.125 1.125H9.75v-4.875c0-.621.504-1.125 1.125-1.125h2.25c.621 0 1.125.504 1.125 1.125V21h4.125c.621 0 1.125-.504 1.125-1.125V9.75M8.25 21h8.25" />
  </svg>
);

/** "What if I paid $X more each month?" — not saved. */
function WhatIf({ value, onChange, base, whatIf }) {
  const [text, setText] = useState('');
  const months = base.payoffDate && whatIf.payoffDate ? base.paymentsRemaining - whatIf.paymentsRemaining : 0;
  const interest = base.interestRemaining - whatIf.interestRemaining;
  return (
    <section aria-labelledby="home-whatif-title" className="space-y-2">
      <h2 id="home-whatif-title" className={sectionLabelClass}>What if I paid more?</h2>
      <div className={panelClass}>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
          <div className="flex-1">
            <label htmlFor="home-whatif" className="text-sm font-medium text-stone-700 dark:text-stone-300">
              Extra principal each month, starting next payment
            </label>
            <input
              id="home-whatif"
              type="range"
              min={0}
              max={WHAT_IF_MAX}
              step={WHAT_IF_STEP}
              value={Math.min(value, WHAT_IF_MAX)}
              onChange={(e) => { onChange(Number(e.target.value)); setText(''); }}
              className="mt-2 w-full accent-amber-500"
            />
          </div>
          <div className="relative w-32">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-stone-400">$</span>
            <input
              type="text"
              inputMode="decimal"
              aria-label="Extra principal per month"
              value={text || centsToField(value)}
              onChange={(e) => {
                setText(e.target.value);
                onChange(parseMoneyInput(e.target.value).cents ?? 0);
              }}
              className="w-full rounded-xl border border-stone-200 bg-white py-1.5 pl-7 pr-3 text-sm text-stone-900 shadow-sm focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
            />
          </div>
        </div>
        <p className="mt-3 text-sm text-stone-600 dark:text-stone-300" aria-live="polite">
          {value > 0 ? (
            <>
              Pays off <span className="font-semibold text-stone-900 dark:text-stone-100">{formatMonth(whatIf.payoffDate)}</span>
              {months > 0 && <>, {formatDuration(months)} sooner</>}, saving{' '}
              <span className="font-semibold text-teal-700 dark:text-teal-400">{formatCurrency(interest)}</span> in interest.
            </>
          ) : (
            'Slide to see how extra principal changes your payoff date and interest.'
          )}
        </p>
      </div>
    </section>
  );
}

/**
 * Accounts → Home tab. Tracks home value and the mortgage burn-down from the
 * `home_tracking` preference. Deliberately separate from accounts and net worth.
 *
 * Props:
 *  - dialog: null | 'setup' | 'valuation' (owned by AccountsPage so the
 *    mobile page actions can open them)
 *  - onDialogChange(next)
 */
export default function HomeTab({ dialog, onDialogChange }) {
  const query = useUserPreference(HOME_TRACKING_KEY);
  // Saved-but-not-yet-refetched value, tied to the query data it replaces so
  // it drops away as soon as the refetched preference arrives.
  const [pending, setPending] = useState(null); // { value, at } | null
  const [error, setError] = useState('');
  const [whatIfExtra, setWhatIfExtra] = useState(0);
  const today = getTodayString();

  const state = useMemo(
    () => (pending && pending.at === query.dataUpdatedAt ? pending.value : normalizeHomeTracking(query.data)),
    [pending, query.data, query.dataUpdatedAt],
  );
  // One home for now; the data shape allows more later.
  const home = state.homes[0] ?? null;

  const projection = useMemo(() => (home ? buildHomeProjection(home, { today }) : null), [home, today]);
  const whatIfProjection = useMemo(
    () => (home?.mortgage && whatIfExtra > 0 ? buildHomeProjection(home, { today, additionalMonthly: whatIfExtra }) : null),
    [home, today, whatIfExtra],
  );
  const shown = whatIfProjection ?? projection;

  /**
   * Persist the whole preference. `optimistic` shows `next` before the write
   * finishes (list edits); the setup form passes false so it stays mounted,
   * with the user's input, until the write succeeds.
   */
  async function save(next, { optimistic = true } = {}) {
    const at = query.dataUpdatedAt;
    if (optimistic) setPending({ value: next, at });
    setError('');
    try {
      await setUserPreferenceOffline(HOME_TRACKING_KEY, next);
      setPending({ value: next, at });
    } catch (err) {
      setPending(null);
      setError(err?.message || 'Failed to save home details.');
      throw err;
    }
  }

  async function handleSetupSave(nextHome, costs) {
    let next = upsertHome(state, nextHome);
    const saved = next.homes.find((h) => h.id === nextHome.id) ?? next.homes.at(-1);
    const anyCost = costs.property_tax_annual || costs.insurance_annual || costs.pmi_monthly || costs.hoa_monthly;
    if (anyCost || saved.costs.length) next = recordCosts(next, saved.id, costs);
    // Not optimistic: a failed first save must leave the form (and its
    // error) in place for a retry, not swap in the not-yet-saved home.
    await save(next, { optimistic: false });
    onDialogChange(null);
  }

  async function handleDelete() {
    // Close first: the optimistic removal would otherwise turn the still-open
    // edit form into an empty "Track your home" form.
    onDialogChange(null);
    await save(removeHome(state, home.id)).catch(() => {});
  }

  const addEntry = (list, entry) => save(addListEntry(state, home.id, list, entry));
  const removeEntry = (list, id) => save(removeListEntry(state, home.id, list, id)).catch(() => {});

  // An unset preference reads as null (no home yet), so only a failed read
  // with nothing cached is "unavailable" here, not isQueryUnavailable's null.
  if (query.isError && query.data == null) {
    return (
      <DataUnavailable
        eyebrow="Home"
        title="Home details unavailable"
        message="Couldn't load your home and mortgage details."
        onRetry={() => query.refetch()}
        retrying={query.isFetching}
      />
    );
  }

  if (query.isLoading) {
    return <div className="h-48 animate-pulse rounded-2xl bg-stone-200/60 dark:bg-stone-700/60" />;
  }

  // Dialogs render after the content in a fixed position, so switching
  // between the empty state and the home view never remounts an open form.
  const setupModal = dialog === 'setup' && (
    <Modal title={home ? 'Edit home' : 'Track your home'} onClose={() => onDialogChange(null)} wide>
      <HomeSetupForm
        home={home}
        onSave={handleSetupSave}
        onDelete={home ? handleDelete : undefined}
        onCancel={() => onDialogChange(null)}
      />
    </Modal>
  );

  const valuationModal = dialog === 'valuation' && home && (
    <Modal title="Add valuation" onClose={() => onDialogChange(null)}>
      <HomeEntryForm
        list="valuations"
        autoFocus
        onCancel={() => onDialogChange(null)}
        onAdd={async (entry) => {
          await addEntry('valuations', entry);
          onDialogChange(null);
        }}
      />
    </Modal>
  );

  const content = !home ? (
    <div className={panelClass}>
      <EmptyState
        icon={HouseIcon}
        title="Track your home"
        hint="Enter your home's value and fixed-rate mortgage to see equity and a payoff timeline. It stays separate from your net worth."
        action={<Button variant="primary" className="mobile:hidden" onClick={() => onDialogChange('setup')}>Track your home</Button>}
      />
    </div>
  ) : (
    <div className="space-y-6">
      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
          <span className="mr-1.5">⚠</span>{error}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 mobile:hidden">
        <p className="text-sm text-stone-500 dark:text-stone-400">
          {maskAccountName(home.name)}{home.mortgage ? ' · fixed-rate mortgage' : ''}
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" size="sm" onClick={() => onDialogChange('setup')}>Edit home</Button>
          <Button variant="primary" size="sm" onClick={() => onDialogChange('valuation')}>Add valuation</Button>
        </div>
      </div>

      <HomeSummary home={home} projection={shown} whatIfActive={Boolean(whatIfProjection)} />

      {home.mortgage && shown.series.length > 0 && (
        <Suspense fallback={<div className="h-80 animate-pulse rounded-2xl bg-stone-100 dark:bg-stone-700/50" />}>
          <MortgageChart series={shown.series} today={today} payoffDate={shown.payoffRowDate} />
        </Suspense>
      )}

      {home.mortgage && projection.payoffDate && (
        <WhatIf value={whatIfExtra} onChange={setWhatIfExtra} base={projection} whatIf={whatIfProjection ?? projection} />
      )}

      <HomeHistory home={home} onAdd={addEntry} onRemove={removeEntry} onEditCosts={() => onDialogChange('setup')} />
    </div>
  );

  return (
    <>
      {content}
      {setupModal}
      {valuationModal}
    </>
  );
}
