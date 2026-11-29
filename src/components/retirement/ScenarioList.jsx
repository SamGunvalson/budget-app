import Button from '../common/Button';
import { formatCurrency } from '../../utils/helpers';
import { SPENDING_MODELS, WITHDRAWAL_STRATEGIES } from '../../utils/retirementPlan';
import { formatSuccess, sectionLabelClass } from './retirementFormat';

/**
 * Side-by-side scenario cards: pick one to view, edit or duplicate it.
 *
 * Props:
 *  - scenarios: plan.scenarios
 *  - results: Map(id → evaluateScenario() output)
 *  - activeId, target (success %), currentYear
 *  - onSelect(id), onEdit(id), onDuplicate(id), onAdd()
 */
export default function ScenarioList({ scenarios, results, activeId, target, currentYear, onSelect, onEdit, onDuplicate, onAdd }) {
  return (
    <section aria-labelledby="retire-scenarios-title" className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h2 id="retire-scenarios-title" className={sectionLabelClass}>Scenarios</h2>
        <Button variant="ghost" size="sm" className="mobile:hidden" onClick={onAdd}>+ New scenario</Button>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {scenarios.map((s) => {
          const r = results.get(s.id);
          const active = s.id === activeId;
          const success = r?.historical?.successRate;
          const short = success != null && success < target / 100;
          const retireAge = r ? r.age + r.retireAt : null;
          return (
            <li key={s.id}>
              <div
                className={`flex h-full flex-col rounded-2xl border bg-white p-4 shadow-sm transition-colors dark:bg-stone-800 ${
                  active ? 'border-stone-900 dark:border-stone-100' : 'border-stone-200/60 dark:border-stone-700/60'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelect(s.id)}
                  aria-pressed={active}
                  className="-m-1 rounded-xl p-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
                >
                  <span className="block truncate text-sm font-semibold text-stone-900 dark:text-stone-100">{s.name}</span>
                  <span className="mt-0.5 block text-xs text-stone-500 dark:text-stone-400">
                    {r?.retireSolved ? 'Earliest safe' : 'Retire'} {r?.unreachable ? '— not reached' : retireAge != null ? `at ${retireAge} (${currentYear + r.retireAt})` : ''}
                    {' · '}{SPENDING_MODELS[s.spending_model.type].label}
                    {r?.historical?.tax && <>{' · '}{WITHDRAWAL_STRATEGIES[s.withdrawal_strategy.type].label}</>}
                  </span>
                  <span className="mt-3 flex items-end justify-between gap-3">
                    <span>
                      <span className={`block font-display text-3xl leading-none tabular-nums ${short ? 'text-red-600 dark:text-red-400' : 'text-stone-900 dark:text-stone-100'}`}>
                        {formatSuccess(success)}
                      </span>
                      <span className="mt-1 block text-[11px] font-semibold uppercase tracking-[0.1em] text-stone-500 dark:text-stone-400">success</span>
                    </span>
                    <span className="text-right">
                      <span className="block text-sm font-semibold tabular-nums text-stone-900 dark:text-stone-100">
                        {r ? formatCurrency(r.inputs.spending, 'USD', { hideCents: true }) : '—'}/yr
                      </span>
                      <span className="block text-xs text-stone-500 dark:text-stone-400">
                        {s.annual_spending == null ? 'actual spending' : 'spending'}
                      </span>
                      {r?.historical?.tax && (
                        <span className="mt-1 block text-xs tabular-nums text-stone-500 dark:text-stone-400">
                          {formatCurrency(r.historical.tax.lifetime, 'USD', { hideCents: true })} lifetime tax
                        </span>
                      )}
                    </span>
                  </span>
                </button>
                <div className="mt-3 flex gap-1 border-t border-stone-200/60 pt-2 dark:border-stone-700/60">
                  <Button variant="ghost" size="sm" onClick={() => onEdit(s.id)}>Edit</Button>
                  <Button variant="ghost" size="sm" onClick={() => onDuplicate(s.id)}>Duplicate</Button>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
