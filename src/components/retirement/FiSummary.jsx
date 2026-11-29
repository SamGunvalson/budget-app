import { formatCurrency } from '../../utils/helpers';
import { HISTORICAL_SOURCE } from '../../data/historicalReturns';
import { TAX_YEAR } from '../../data/taxTables';
import { formatBp } from '../../utils/retirementPlan';
import { formatRetireAt, formatSuccess, formatYears } from './retirementFormat';

const TICK_MASK = 'repeating-linear-gradient(90deg, #000 0 calc(2.5% - 2px), transparent calc(2.5% - 2px) 2.5%)';

function Stat({ label, value, sub, negative = false, delay = 0 }) {
  return (
    <div
      className="min-w-0 animate-fade-in-up rounded-2xl border border-stone-200/60 bg-white p-4 shadow-sm sm:p-5 dark:border-stone-700/60 dark:bg-stone-800"
      style={{ animationDelay: `${delay}ms` }}
    >
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500 dark:text-stone-400">{label}</p>
      <p className={`mt-2 break-words text-xl font-bold tabular-nums sm:text-2xl ${negative ? 'text-red-600 dark:text-red-400' : 'text-stone-900 dark:text-stone-100'}`}>
        {value}
      </p>
      {sub && <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{sub}</p>}
    </div>
  );
}

/**
 * Forest headline (when you could be financially independent) plus the
 * active scenario's key numbers.
 *
 * Props:
 *  - result: evaluateScenario() output for the active scenario
 *  - plan: normalized retirement plan
 *  - currentYear: number
 */
export default function FiSummary({ result, plan, currentYear }) {
  const { earliest, age, historical, projection, maxSpending, inputs, retireAt, retireSolved } = result;
  const target = plan.target_success_pct;
  const fi = projection.fiNumber;
  const pct = fi > 0 ? Math.min(100, (inputs.portfolio / fi) * 100) : 100;
  const endAge = inputs.people[0].endAge;
  const success = historical?.successRate ?? null;
  const short = success != null && success < target / 100;

  let headline;
  let sub;
  if (!earliest) {
    headline = 'Not yet';
    sub = `No retirement year before age ${endAge} reaches ${target}% success with these numbers. Try more savings or lower spending.`;
  } else if (earliest.yearsToRetire === 0) {
    headline = 'Now';
    sub = `Retiring today lasts to age ${endAge} in ${formatSuccess(earliest.successRate)} of historical cycles.`;
  } else {
    headline = `Age ${age + earliest.yearsToRetire}`;
    sub = `In ${currentYear + earliest.yearsToRetire}, ${formatYears(earliest.yearsToRetire)} from now. Lasts to age ${endAge} in ${formatSuccess(earliest.successRate)} of historical cycles.`;
  }

  return (
    <div className="space-y-4">
      <section aria-label="Financial independence" className="rounded-2xl bg-forest p-6 text-[#fbfcf2] shadow-lg shadow-stone-900/10 sm:p-7">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-xl">
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#d8e9d8]">
              Earliest safe retirement · {target}% success
            </p>
            <p className={`mt-1.5 font-display text-5xl font-normal leading-none tracking-tight sm:text-6xl ${earliest ? '' : 'text-[#f5b887]'}`}>
              {headline}
            </p>
            <p className="mt-2 text-sm text-[#daeadc]">{sub}</p>
          </div>
          <dl className="flex gap-8">
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#d8e9d8]">Portfolio</dt>
              <dd className="mt-1 text-xl font-bold tabular-nums">{formatCurrency(inputs.portfolio, 'USD', { hideCents: true })}</dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#d8e9d8]">FI number</dt>
              <dd className="mt-1 text-xl font-bold tabular-nums">{formatCurrency(fi, 'USD', { hideCents: true })}</dd>
              {projection.taxAtFI > 0 && (
                <dd className="mt-0.5 text-xs text-[#daeadc]">incl. {formatCurrency(projection.taxAtFI, 'USD', { hideCents: true })}/yr tax</dd>
              )}
            </div>
          </dl>
        </div>
        <div className="mt-6">
          <div
            aria-hidden="true"
            className="h-4"
            style={{
              background: `linear-gradient(to right, #b8d9ac 0 ${pct}%, rgba(251,252,242,0.18) ${pct}% 100%)`,
              maskImage: TICK_MASK,
              WebkitMaskImage: TICK_MASK,
            }}
          />
          <div className="mt-2 flex justify-between text-xs text-[#ecf4e9]">
            <span>{Math.floor(pct)}% of your FI number</span>
            <span>{(plan.assumptions.swr_bp / 100).toFixed(2).replace(/\.?0+$/, '')}% withdrawal rate</span>
          </div>
        </div>
      </section>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Stat
          label={retireSolved ? 'Success at earliest' : 'Success at your age'}
          value={formatSuccess(success)}
          negative={short}
          sub={historical ? `${historical.successes} of ${historical.cycles} cycles, ${formatRetireAt(age, retireAt, currentYear)}` : 'Plan is longer than the market history'}
        />
        <Stat
          label="Max safe spending"
          value={
            inputs.model?.type === 'percent'
              ? `${formatBp(inputs.model.rate_bp)}% of portfolio`
              : maxSpending == null
                ? '—'
                : `${formatCurrency(maxSpending, 'USD', { hideCents: true })}/yr`
          }
          sub={
            inputs.model?.type === 'percent'
              ? 'Spending follows the balance each year, so there is no fixed maximum'
              : `At ${target}% success, retiring ${retireAt === 0 ? 'now' : `at ${age + retireAt}`}`
          }
          delay={80}
        />
        <Stat
          label="Simple projection"
          value={projection.yearsToFI == null ? 'Beyond plan' : projection.yearsToFI === 0 ? 'Reached' : `${currentYear + projection.yearsToFI}`}
          sub={`At ${(plan.assumptions.projection_real_return_bp / 100).toFixed(1)}% real return`}
          delay={160}
        />
        <Stat
          label={`Coast FI at ${projection.coastAge}`}
          value={formatCurrency(projection.coastNumber, 'USD', { hideCents: true })}
          sub={inputs.portfolio >= projection.coastNumber ? 'Reached: you could stop saving' : 'Invested today, it grows to your FI number'}
          delay={240}
        />
      </div>
      <p className="px-1 text-xs text-stone-500 dark:text-stone-400">
        Backtested against US stock and bond returns {HISTORICAL_SOURCE.firstYear}–{HISTORICAL_SOURCE.lastYear} in today&apos;s dollars,{' '}
        {historical?.tax ? `with ${TAX_YEAR} federal tax brackets held level with inflation` : 'before taxes'}.
        Past markets don&apos;t guarantee future ones.
      </p>
    </div>
  );
}
