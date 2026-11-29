import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import TopBar from '../components/common/TopBar';
import PageHeader from '../components/common/PageHeader';
import Button from '../components/common/Button';
import DataUnavailable from '../components/common/DataUnavailable';
import EmptyState from '../components/common/EmptyState';
import Modal from '../components/common/Modal';
import FiSummary from '../components/retirement/FiSummary';
import ScenarioList from '../components/retirement/ScenarioList';
import RetirementSetupForm from '../components/retirement/RetirementSetupForm';
import ScenarioForm from '../components/retirement/ScenarioForm';
import { panelClass } from '../components/retirement/retirementFormat';
import usePageActions from '../hooks/usePageActions';
import useRetirementActuals from '../hooks/useRetirementActuals';
import { useUserPreference } from '../hooks/queries';
import { setUserPreferenceOffline } from '../services/offlineAware';
import { HISTORICAL_RETURNS } from '../data/historicalReturns';
import { formatCurrency } from '../utils/helpers';
import {
  RETIREMENT_PLAN_KEY,
  duplicateScenario,
  evaluateScenario,
  isPlanReady,
  newScenario,
  normalizeRetirementPlan,
  removeScenario,
  upsertScenario,
} from '../utils/retirementPlan';

// Recharts stays out of the page bundle until a chart renders.
const HistoricalChart = lazy(() => import('../components/retirement/HistoricalChart'));
const ProjectionChart = lazy(() => import('../components/retirement/ProjectionChart'));
const TaxChart = lazy(() => import('../components/retirement/TaxChart'));

const chartFallback = <div className="h-80 animate-pulse rounded-2xl bg-stone-100 dark:bg-stone-700/50" />;

const icons = {
  plus: (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
    </svg>
  ),
  edit: (
    <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M10.5 6h9.75M10.5 6a1.5 1.5 0 11-3 0m3 0a1.5 1.5 0 10-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 01-3 0m3 0a1.5 1.5 0 00-3 0m-9.75 0h9.75" />
    </svg>
  ),
  sun: (
    <svg fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" d="M12 3v2.25m6.364.386l-1.591 1.591M21 12h-2.25m-.386 6.364l-1.591-1.591M12 18.75V21m-4.773-4.227l-1.591 1.591M5.25 12H3m4.227-4.773L5.636 5.636M15.75 12a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0z" />
    </svg>
  ),
};

/**
 * Retirement / financial independence planner. The plan lives in the
 * `retirement_plan` preference; portfolio, spending and savings default to
 * the user's actual accounts and last 12 months of transactions.
 */
export default function RetirementPage() {
  useEffect(() => { document.title = 'Budget App | Retirement'; }, []);
  const currentYear = new Date().getFullYear();

  const query = useUserPreference(RETIREMENT_PLAN_KEY);
  // Saved-but-not-yet-refetched value, tied to the query data it replaces.
  const [pending, setPending] = useState(null); // { value, at } | null
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(null); // null | 'setup' | 'new' | scenario id
  const [selectedId, setSelectedId] = useState(null);

  const plan = useMemo(
    () => (pending && pending.at === query.dataUpdatedAt ? pending.value : normalizeRetirementPlan(query.data)),
    [pending, query.data, query.dataUpdatedAt],
  );
  const ready = isPlanReady(plan);
  const actuals = useRetirementActuals(plan.account_ids);

  const results = useMemo(() => {
    if (!ready || actuals.isLoading || actuals.failed) return null;
    const ctx = {
      currentYear,
      portfolio: actuals.portfolio,
      accounts: actuals.included,
      actualSpending: actuals.spending,
      actualSavings: actuals.savings,
    };
    return new Map(plan.scenarios.map((s) => [s.id, evaluateScenario(plan, s, ctx, HISTORICAL_RETURNS)]));
  }, [ready, plan, actuals.isLoading, actuals.failed, actuals.portfolio, actuals.included, actuals.spending, actuals.savings, currentYear]);

  // One draft per "New scenario" opening, so its id is stable while editing.
  const newDraft = useMemo(() => (dialog === 'new' ? newScenario('New scenario') : null), [dialog]);

  const activeId = plan.scenarios.some((s) => s.id === selectedId) ? selectedId : plan.active_scenario_id;
  const active = results?.get(activeId) ?? null;

  async function save(next) {
    const at = query.dataUpdatedAt;
    setError('');
    try {
      await setUserPreferenceOffline(RETIREMENT_PLAN_KEY, next);
      setPending({ value: next, at });
    } catch (err) {
      setError(err?.message || 'Failed to save your plan.');
      throw err;
    }
  }

  async function saveScenario(scenario) {
    const next = upsertScenario(plan, scenario);
    await save(next);
    setSelectedId(next.active_scenario_id);
    setDialog(null);
  }

  async function handleDuplicate(id) {
    const next = duplicateScenario(plan, id);
    await save(next).catch(() => {});
    setSelectedId(next.active_scenario_id);
  }

  async function handleDelete(id) {
    setDialog(null);
    await save(removeScenario(plan, id)).catch(() => {});
  }

  usePageActions(
    ready
      ? [
          { id: 'edit-plan', label: 'Edit plan', variant: 'secondary', icon: icons.edit, onSelect: () => setDialog('setup') },
          { id: 'new-scenario', label: 'New scenario', variant: 'primary', icon: icons.plus, onSelect: () => setDialog('new') },
        ]
      : [{ id: 'set-up', label: 'Set up plan', variant: 'primary', icon: icons.plus, onSelect: () => setDialog('setup') }],
  );

  let content;
  if (query.isError && query.data == null) {
    content = (
      <DataUnavailable
        eyebrow="Retirement"
        title="Plan unavailable"
        message="Couldn't load your retirement plan."
        onRetry={() => query.refetch()}
        retrying={query.isFetching}
      />
    );
  } else if (query.isLoading || (ready && actuals.isLoading)) {
    content = <div className="h-56 animate-pulse rounded-2xl bg-forest/85" />;
  } else if (!ready) {
    content = (
      <div className={panelClass}>
        <EmptyState
          icon={icons.sun}
          title="When could you be financially independent?"
          hint="Enter your birth year and pick the accounts that hold your investments. Spending and savings come from your transactions, and every plan is tested against market history since 1871."
          action={<Button variant="primary" className="mobile:hidden" onClick={() => setDialog('setup')}>Set up plan</Button>}
        />
      </div>
    );
  } else if (actuals.failed) {
    content = (
      <DataUnavailable
        eyebrow="Retirement"
        title="Balances unavailable"
        message="Couldn't load your account balances or transactions, so the plan can't be calculated."
        onRetry={() => actuals.failed.refetch?.()}
        retrying={actuals.failed.isFetching}
      />
    );
  } else if (active) {
    content = (
      <div className="space-y-6">
        <FiSummary result={active} plan={plan} currentYear={currentYear} />

        <p className="px-1 text-sm text-stone-600 dark:text-stone-300">
          {actuals.monthsOfData > 0 ? (
            <>
              Over your last {actuals.monthsOfData < 12 ? `${actuals.monthsOfData} months (annualized)` : '12 months'} you spent{' '}
              <span className="font-semibold text-ink">{formatCurrency(actuals.spending, 'USD', { hideCents: true })}</span> and saved{' '}
              <span className="font-semibold text-ink">{formatCurrency(actuals.savings, 'USD', { hideCents: true })}</span>
              {actuals.savingsRate != null && <> ({Math.round(actuals.savingsRate * 100)}% of income)</>}.
              {' '}Scenarios use these unless you override them.
            </>
          ) : (
            'No transactions in the last 12 months yet, so enter spending and savings in each scenario.'
          )}
        </p>

        <ScenarioList
          scenarios={plan.scenarios}
          results={results}
          activeId={activeId}
          target={plan.target_success_pct}
          currentYear={currentYear}
          onSelect={setSelectedId}
          onEdit={(id) => setDialog(id)}
          onDuplicate={handleDuplicate}
          onAdd={() => setDialog('new')}
        />

        <Suspense fallback={chartFallback}>
          {active.historical ? (
            <HistoricalChart historical={active.historical} age={active.age} currentYear={currentYear} />
          ) : (
            <div className={panelClass}>
              <p className="text-sm text-stone-600 dark:text-stone-300">
                This plan runs {active.inputs.people.map((p) => p.endAge - p.age).reduce((a, b) => Math.max(a, b))} years, longer than the
                market history, so it can&apos;t be backtested. Shorten the plan age in Edit plan.
              </p>
            </div>
          )}
          {active.historical?.tax && (
            <TaxChart
              historical={active.historical}
              age={active.age}
              currentYear={currentYear}
              spending={active.inputs.spending}
              strategy={plan.scenarios.find((s) => s.id === activeId).withdrawal_strategy}
            />
          )}
          <ProjectionChart
            projection={active.projection}
            age={active.age}
            currentYear={currentYear}
            realReturnBp={plan.assumptions.projection_real_return_bp}
          />
        </Suspense>
      </div>
    );
  }

  const editing = dialog === 'new' ? newDraft : dialog && dialog !== 'setup' ? plan.scenarios.find((s) => s.id === dialog) : null;

  return (
    <div className="app-bg min-h-screen">
      <TopBar pageName="Retirement" />
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6">
        <PageHeader eyebrow="Financial independence" title="Retirement">
          {ready && (
            <>
              <Button variant="secondary" className="mobile:hidden" onClick={() => setDialog('setup')}>Edit plan</Button>
              <Button variant="primary" className="mobile:hidden" onClick={() => setDialog('new')}>New scenario</Button>
            </>
          )}
        </PageHeader>

        {error && (
          <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
            <span className="mr-1.5">⚠</span>{error}
          </div>
        )}

        {content}
      </div>

      {dialog === 'setup' && (
        <Modal title={ready ? 'Edit plan' : 'Set up your plan'} onClose={() => setDialog(null)} wide>
          {/* The form seeds its account list and tax treatments from the
              balances, so wait for them rather than start from an empty list. */}
          {actuals.isLoading ? (
            <div className="h-64 animate-pulse rounded-2xl bg-stone-100 dark:bg-stone-700/50" aria-label="Loading your accounts" />
          ) : (
            <RetirementSetupForm
              plan={plan}
              accounts={actuals.candidates}
              currentYear={currentYear}
              onSave={async (next) => { await save(next); setDialog(null); }}
              onCancel={() => setDialog(null)}
            />
          )}
        </Modal>
      )}
      {editing && (
        <Modal title={dialog === 'new' ? 'New scenario' : 'Edit scenario'} onClose={() => setDialog(null)} wide>
          <ScenarioForm
            key={dialog}
            scenario={editing}
            isNew={dialog === 'new'}
            hasPartner={Boolean(plan.partner)}
            taxEnabled={plan.tax.enabled}
            actuals={actuals}
            onSave={saveScenario}
            onDelete={plan.scenarios.length > 1 ? () => handleDelete(editing.id) : undefined}
            onCancel={() => setDialog(null)}
          />
        </Modal>
      )}
    </div>
  );
}
