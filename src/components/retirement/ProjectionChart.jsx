import { useMemo } from 'react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatPreMaskedAxisDollar, formatPreMaskedDollars, toDollars } from '../../utils/helpers';
import { CHART_AXIS } from '../../constants/chartColors';
import { RETIRE_COLORS, panelClass, sectionLabelClass } from './retirementFormat';

const LINE = 'var(--app-line)';
const PANEL = 'var(--app-panel)';

/** Round up to 1, 2, 2.5 or 5 × a power of ten, so axis ticks are round numbers. */
function niceCeil(v) {
  if (!(v > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  const step = [1, 2, 2.5, 5, 10].find((m) => m * pow >= v);
  return step * pow;
}

function ChartTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return (
    <div className="rounded-xl border border-stone-200/60 bg-white px-3.5 py-2.5 shadow-lg shadow-stone-900/10 dark:border-stone-700/60 dark:bg-stone-800 dark:shadow-stone-900/50">
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-stone-500 dark:text-stone-400">
        Age {row.age} · {row.year}
      </p>
      <p className="mt-0.5 font-display text-xl leading-tight tabular-nums text-ink">
        {formatPreMaskedDollars(row.balance, 'USD', { hideCents: true })}
      </p>
    </div>
  );
}

/**
 * The simple path: saving every year at a fixed real return until the
 * portfolio crosses the FI number (gold line).
 *
 * Props: projection (projectToFI output), age, currentYear, realReturnBp
 */
export default function ProjectionChart({ projection, age, currentYear, realReturnBp }) {
  const data = useMemo(
    () => projection.series.map((p) => ({ age: age + p.t, year: currentYear + p.t, balance: toDollars(p.balance) })),
    [projection.series, age, currentYear],
  );
  const target = toDollars(projection.fiNumber);
  const yMax = niceCeil(Math.max(target, ...data.map((d) => d.balance)) * 1.05);

  return (
    <section aria-labelledby="retire-proj-title" className="space-y-2">
      <h2 id="retire-proj-title" className={sectionLabelClass}>Path to your FI number</h2>
      <div className={panelClass}>
        <ResponsiveContainer width="100%" height={220}>
          <AreaChart data={data} margin={{ top: 18, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={LINE} strokeOpacity={0.7} />
            <XAxis dataKey="age" tick={{ fill: CHART_AXIS, fontSize: 11 }} axisLine={false} tickLine={false} tickMargin={8} minTickGap={24} />
            <YAxis
              domain={[0, yMax]}
              tickFormatter={formatPreMaskedAxisDollar}
              tick={{ fill: CHART_AXIS, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickCount={4}
              width={72}
            />
            <Tooltip content={<ChartTooltip />} cursor={{ stroke: LINE, strokeWidth: 1 }} />
            <ReferenceLine
              y={target}
              stroke={RETIRE_COLORS.target}
              strokeWidth={1.75}
              strokeDasharray="5 4"
              label={{ value: 'FI number', position: 'insideTopLeft', fontSize: 10, fontWeight: 600, fill: CHART_AXIS }}
            />
            <Area
              type="monotone"
              dataKey="balance"
              stroke={RETIRE_COLORS.median}
              strokeWidth={2.25}
              fill={RETIRE_COLORS.median}
              fillOpacity={0.1}
              dot={false}
              activeDot={{ r: 4.5, strokeWidth: 2, fill: PANEL, stroke: RETIRE_COLORS.median }}
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
        <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
          A smooth {(realReturnBp / 100).toFixed(1)}% a year after inflation, minus fees. Real markets are bumpier; the chart above shows how much.
        </p>
      </div>
    </section>
  );
}
