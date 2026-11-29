import { useMemo } from 'react';
import { Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatCurrency, formatPreMaskedAxisDollar, formatPreMaskedDollars, toDollars } from '../../utils/helpers';
import { CHART_AXIS, CHART_SPENDING } from '../../constants/chartColors';
import { PENALTY_FREE_AGE } from '../../data/taxTables';
import { WITHDRAWAL_STRATEGIES } from '../../utils/retirementPlan';
import { panelClass, sectionLabelClass } from './retirementFormat';

const LINE = 'var(--app-line)';

function ChartTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-xl border border-stone-200/60 bg-white px-3.5 py-2.5 shadow-lg shadow-stone-900/10 dark:border-stone-700/60 dark:bg-stone-800 dark:shadow-stone-900/50">
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-stone-500 dark:text-stone-400">
        Age {row.age} · {row.year}
      </p>
      <p className="mt-0.5 font-display text-xl leading-tight tabular-nums text-ink">
        {formatPreMaskedDollars(row.tax, 'USD', { hideCents: true })}
      </p>
      <p className="text-xs text-stone-500 dark:text-stone-400">median tax and penalties</p>
    </div>
  );
}

function Stat({ label, value, sub }) {
  return (
    <div className="min-w-0">
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-500 dark:text-stone-400">{label}</p>
      <p className="mt-1 text-lg font-bold tabular-nums text-stone-900 dark:text-stone-100">{value}</p>
      {sub && <p className="text-xs text-stone-500 dark:text-stone-400">{sub}</p>}
    </div>
  );
}

/**
 * Median income tax (plus early-withdrawal penalties) by age in retirement,
 * with first-year and lifetime totals.
 *
 * Props: historical (runHistorical output with .tax), age, currentYear,
 *        spending (after-tax target, cents), strategy (withdrawal_strategy)
 */
export default function TaxChart({ historical, age, currentYear, spending, strategy }) {
  const { tax, retireAt } = historical;
  const data = useMemo(
    () =>
      tax.byYear
        .map((v, t) => ({ t, age: age + t, year: currentYear + t, tax: toDollars(v) }))
        .filter((d) => d.t >= retireAt),
    [tax.byYear, age, currentYear, retireAt],
  );
  const effective = spending + tax.firstYear > 0 ? tax.firstYear / (spending + tax.firstYear) : 0;
  const retireAge = age + retireAt;

  return (
    <section aria-labelledby="retire-tax-title" className="space-y-2">
      <h2 id="retire-tax-title" className={sectionLabelClass}>Taxes in retirement · {WITHDRAWAL_STRATEGIES[strategy.type].label}</h2>
      <div className={panelClass}>
        <div className="mb-4 grid grid-cols-2 gap-4 sm:grid-cols-3">
          <Stat
            label="First retired year"
            value={formatCurrency(tax.firstYear, 'USD', { hideCents: true })}
            sub={strategy.type === 'ladder' ? 'Includes tax on Roth conversions' : `${Math.round(effective * 100)}% of what you withdraw`}
          />
          <Stat label="Lifetime (median)" value={formatCurrency(tax.lifetime, 'USD', { hideCents: true })} sub="Federal, state and penalties" />
          <Stat
            label="Early access"
            value={retireAge < PENALTY_FREE_AGE ? `${PENALTY_FREE_AGE - retireAge} yrs before 59½` : 'Penalty-free'}
            sub={retireAge < PENALTY_FREE_AGE ? 'Taxable and Roth basis first, then 10% penalty' : 'Retiring at or after 59½'}
          />
        </div>
        {data.length > 0 && (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={LINE} strokeOpacity={0.7} />
              <XAxis dataKey="age" tick={{ fill: CHART_AXIS, fontSize: 11 }} axisLine={false} tickLine={false} tickMargin={8} minTickGap={24} />
              <YAxis tickFormatter={formatPreMaskedAxisDollar} tick={{ fill: CHART_AXIS, fontSize: 11 }} axisLine={false} tickLine={false} tickCount={4} width={64} />
              <Tooltip content={<ChartTooltip />} cursor={{ fill: LINE, fillOpacity: 0.35 }} />
              {retireAge < PENALTY_FREE_AGE && (
                <ReferenceLine x={PENALTY_FREE_AGE} stroke={CHART_AXIS} strokeDasharray="2 3"
                  label={{ value: '59½', position: 'top', fontSize: 10, fontWeight: 600, fill: CHART_AXIS }} />
              )}
              <Bar dataKey="tax" fill={CHART_SPENDING} radius={[3, 3, 0, 0]} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        )}
        <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
          Median across historical cycles, in today&apos;s dollars. Jumps usually mark Social Security starting or required minimum
          distributions. Dividends aren&apos;t taxed while invested, and every account holds the same stock/bond mix.
        </p>
      </div>
    </section>
  );
}
