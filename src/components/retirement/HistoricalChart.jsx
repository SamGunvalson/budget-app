import { useMemo, useState } from 'react';
import { Area, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatPreMaskedAxisDollar, formatPreMaskedDollars, toDollars } from '../../utils/helpers';
import { CHART_AXIS, CHART_MUTED } from '../../constants/chartColors';
import SegmentedControl from '../common/SegmentedControl';
import { RETIRE_COLORS, panelClass, sectionLabelClass } from './retirementFormat';

const LINE = 'var(--app-line)';
const PANEL = 'var(--app-panel)';

const VIEW_OPTIONS = [
  { value: 'range', label: 'Range' },
  { value: 'all', label: 'All cycles' },
];

function Swatch({ color, label, band = false }) {
  return (
    <span className="flex items-center gap-1.5">
      <svg width="16" height="8" aria-hidden="true" className="shrink-0">
        {band ? (
          <rect x="1" y="0" width="14" height="8" rx="2" fill={color} fillOpacity="0.25" />
        ) : (
          <line x1="1" y1="4" x2="15" y2="4" stroke={color} strokeWidth="2" strokeLinecap="round" />
        )}
      </svg>
      {label}
    </span>
  );
}

function ChartTooltip({ active, payload, worstYear }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const lines = [
    ['Best 10%', row.p90],
    ['Median', row.p50],
    ['Worst 10%', row.p10],
    [`Worst (${worstYear})`, row.worst],
  ];
  return (
    <div className="rounded-xl border border-stone-200/60 bg-white px-3.5 py-2.5 shadow-lg shadow-stone-900/10 dark:border-stone-700/60 dark:bg-stone-800 dark:shadow-stone-900/50">
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-stone-500 dark:text-stone-400">
        Age {row.age} · {row.year}
        {row.retired && <span className="ml-1.5 font-medium normal-case tracking-normal">· retired</span>}
      </p>
      <dl className="mt-1 space-y-0.5 text-sm">
        {lines.map(([label, v]) => (
          <div key={label} className="flex justify-between gap-4">
            <dt className="text-stone-500 dark:text-stone-400">{label}</dt>
            <dd className="tabular-nums text-ink">{formatPreMaskedDollars(v, 'USD', { hideCents: true })}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/**
 * Portfolio balance by age across every historical cycle: the 10th–90th
 * percentile band, the median, and the worst cycle, or every cycle at once.
 *
 * Props:
 *  - historical: runHistorical() output
 *  - age: current age, currentYear: number
 */
export default function HistoricalChart({ historical, age, currentYear }) {
  const [view, setView] = useState('range');
  const { series, retireAt, cycleResults, worstStartYear } = historical;

  // Safe mode: mask once here; the axis and tooltip use formatPreMasked*.
  const data = useMemo(
    () =>
      series.map((p) => {
        const row = {
          t: p.t,
          age: age + p.t,
          year: currentYear + p.t,
          retired: p.t >= retireAt,
          p10: toDollars(p.p10),
          p50: toDollars(p.p50),
          p90: toDollars(p.p90),
          worst: toDollars(p.worst),
        };
        row.band = [row.p10, row.p90];
        return row;
      }),
    [series, age, currentYear, retireAt],
  );
  const cycleData = useMemo(() => {
    if (view !== 'all') return null;
    return series.map((p) => {
      const row = { age: age + p.t };
      cycleResults.forEach((c, i) => { row[`c${i}`] = toDollars(c.balances[p.t]); });
      return row;
    });
  }, [view, series, cycleResults, age]);

  const failed = cycleResults.filter((c) => c.failedAt != null).length;

  return (
    <section aria-labelledby="retire-hist-title" className="space-y-2">
      <h2 id="retire-hist-title" className={sectionLabelClass}>Every start year since {cycleResults[0]?.startYear}</h2>
      <div className={panelClass}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-[11px] font-medium text-soft">
            {view === 'range' ? (
              <>
                <Swatch color={RETIRE_COLORS.band} band label="10th–90th percentile" />
                <Swatch color={RETIRE_COLORS.median} label="Median" />
                <Swatch color={RETIRE_COLORS.worst} label={`Worst (started ${worstStartYear})`} />
              </>
            ) : (
              <>
                <Swatch color={CHART_MUTED} label={`${cycleResults.length - failed} lasted`} />
                <Swatch color={RETIRE_COLORS.worst} label={`${failed} ran out`} />
              </>
            )}
          </div>
          <SegmentedControl size="sm" options={VIEW_OPTIONS} value={view} onChange={setView} ariaLabel="Chart view" />
        </div>

        <ResponsiveContainer width="100%" height={280}>
          <ComposedChart data={view === 'all' ? cycleData : data} margin={{ top: 18, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={LINE} strokeOpacity={0.7} />
            <XAxis dataKey="age" tick={{ fill: CHART_AXIS, fontSize: 11 }} axisLine={false} tickLine={false} tickMargin={8} minTickGap={24} />
            <YAxis tickFormatter={formatPreMaskedAxisDollar} tick={{ fill: CHART_AXIS, fontSize: 11 }} axisLine={false} tickLine={false} tickCount={4} width={72} />
            {view === 'range' ? (
              <>
                <Tooltip content={<ChartTooltip worstYear={worstStartYear} />} cursor={{ stroke: LINE, strokeWidth: 1 }} />
                <Area dataKey="band" stroke="none" fill={RETIRE_COLORS.band} fillOpacity={0.2} isAnimationActive={false} activeDot={false} />
                <Line dataKey="worst" stroke={RETIRE_COLORS.worst} strokeWidth={1.75} dot={false} activeDot={false} isAnimationActive={false} />
                <Line
                  dataKey="p50"
                  stroke={RETIRE_COLORS.median}
                  strokeWidth={2.25}
                  dot={false}
                  activeDot={{ r: 4.5, strokeWidth: 2, fill: PANEL, stroke: RETIRE_COLORS.median }}
                  isAnimationActive={false}
                />
              </>
            ) : (
              cycleResults.map((c, i) => (
                <Line
                  key={c.startYear}
                  dataKey={`c${i}`}
                  stroke={c.failedAt != null ? RETIRE_COLORS.worst : CHART_MUTED}
                  strokeOpacity={c.failedAt != null ? 0.8 : 0.35}
                  strokeWidth={1}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              ))
            )}
            {retireAt > 0 && (
              <ReferenceLine
                x={age + retireAt}
                stroke={CHART_AXIS}
                strokeDasharray="2 3"
                label={{ value: 'Retire', position: 'top', fontSize: 10, fontWeight: 600, fill: CHART_AXIS }}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
        <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
          Each cycle runs your plan through the real market and inflation that followed one start year. Balances are in today&apos;s dollars.
        </p>
      </div>
    </section>
  );
}
