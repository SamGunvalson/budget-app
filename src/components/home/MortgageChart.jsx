import { useMemo, useState } from 'react';
import {
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { toDollars, formatPreMaskedDollars, formatPreMaskedAxisDollar } from '../../utils/helpers';
import { CHART_AXIS, CHART_GOLD, CHART_MUTED } from '../../constants/chartColors';
import SegmentedControl from '../common/SegmentedControl';
import { formatMonth, panelClass, sectionLabelClass } from './homeFormat';

const BALANCE = '#c0607a'; // rose: what is still owed
const EQUITY = 'var(--app-income)';
const PANEL = 'var(--app-panel)';
const LINE = 'var(--app-line)';

const VIEW_OPTIONS = [
  { value: 'balance', label: 'Balance' },
  { value: 'equity', label: 'Equity' },
];

function Swatch({ color, dashed = false, label }) {
  return (
    <span className="flex items-center gap-1.5">
      <svg width="16" height="6" aria-hidden="true" className="shrink-0">
        <line x1="1" y1="3" x2="15" y2="3" stroke={color} strokeWidth="2" strokeLinecap="round" strokeDasharray={dashed ? '3 3' : undefined} />
      </svg>
      {label}
    </span>
  );
}

function ChartTooltip({ active, payload, view }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  const lines =
    view === 'balance'
      ? [
          ['Balance', row.balance],
          ['Original schedule', row.contractBalance],
        ]
      : [
          ['Equity', row.equity],
          ['Value', row.value],
          ['Balance', row.balanceOrZero],
        ];
  return (
    <div className="rounded-xl border border-stone-200/60 bg-white px-3.5 py-2.5 shadow-lg shadow-stone-900/10 dark:border-stone-700/60 dark:bg-stone-800 dark:shadow-stone-900/50">
      <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-stone-500 dark:text-stone-400">
        {formatMonth(row.date)}
        {row.isFuture && <span className="ml-1.5 font-medium normal-case tracking-normal">· projected</span>}
        {row.anchored && <span className="ml-1.5 font-medium normal-case tracking-normal">· statement</span>}
      </p>
      <dl className="mt-1 space-y-0.5 text-sm">
        {lines
          .filter(([, v]) => v != null)
          .map(([label, v]) => (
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
 * MortgageChart — the projected balance against the original schedule, or
 * equity (estimated value minus balance) over time. One point per payment.
 *
 * Props:
 *  - series: buildHomeProjection().series (cents)
 *  - today: YYYY-MM-DD
 *  - payoffDate: YYYY-MM-DD | null
 */
export default function MortgageChart({ series = [], today, payoffDate }) {
  const [view, setView] = useState('balance');
  const hasValue = series.some((s) => s.value != null);

  // Safe mode: mask once here; the axis and tooltip use formatPreMasked*.
  const data = useMemo(
    () =>
      series.map((s) => {
        const balanceOrZero = s.balance ?? (s.contractBalance != null || s.isFuture ? 0 : null);
        return {
          ...s,
          balance: s.balance != null ? toDollars(s.balance) : null,
          contractBalance: s.contractBalance != null ? toDollars(s.contractBalance) : null,
          value: s.value != null ? toDollars(s.value) : null,
          balanceOrZero: balanceOrZero != null ? toDollars(balanceOrZero) : null,
          equity: s.value != null && balanceOrZero != null ? toDollars(s.value - balanceOrZero) : null,
        };
      }),
    [series],
  );

  // Ticks: January of every few years.
  const ticks = useMemo(() => {
    const years = data.length / 12;
    const step = years > 20 ? 5 : years > 8 ? 2 : 1;
    return data.filter((d, i) => i === 0 || (d.date.slice(5, 7) === '01' && Number(d.date.slice(0, 4)) % step === 0)).map((d) => d.date);
  }, [data]);

  const todayDate = useMemo(() => {
    let found = null;
    for (const d of data) if (d.date <= today) found = d.date;
    return found;
  }, [data, today]);

  if (!data.length) return null;
  const activeView = hasValue ? view : 'balance';

  return (
    <section aria-labelledby="home-chart-title" className="space-y-2">
      <h2 id="home-chart-title" className={sectionLabelClass}>
        {activeView === 'balance' ? 'Mortgage burn-down' : 'Equity over time'}
      </h2>
      <div className={panelClass}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-[11px] font-medium text-soft">
            {activeView === 'balance' ? (
              <>
                <Swatch color={BALANCE} label="Projected balance" />
                <Swatch color={CHART_MUTED} dashed label="Original schedule" />
              </>
            ) : (
              <>
                <Swatch color={EQUITY} label="Equity" />
                <Swatch color={CHART_GOLD} label="Estimated value" />
              </>
            )}
          </div>
          {hasValue && <SegmentedControl size="sm" options={VIEW_OPTIONS} value={activeView} onChange={setView} ariaLabel="Chart view" />}
        </div>

        <ResponsiveContainer width="100%" height={260}>
          <ComposedChart data={data} margin={{ top: 18, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid vertical={false} stroke={LINE} strokeOpacity={0.7} />
            <XAxis
              dataKey="date"
              ticks={ticks}
              tickFormatter={(d) => d.slice(0, 4)}
              tick={{ fill: CHART_AXIS, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickMargin={8}
            />
            <YAxis
              tickFormatter={formatPreMaskedAxisDollar}
              tick={{ fill: CHART_AXIS, fontSize: 11 }}
              axisLine={false}
              tickLine={false}
              tickCount={4}
              width={64}
            />
            <Tooltip content={<ChartTooltip view={activeView} />} cursor={{ stroke: LINE, strokeWidth: 1 }} />

            {activeView === 'balance' ? (
              <>
                <Line
                  type="monotone"
                  dataKey="contractBalance"
                  stroke={CHART_MUTED}
                  strokeWidth={1.75}
                  strokeDasharray="4 4"
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Area
                  type="monotone"
                  dataKey="balance"
                  stroke={BALANCE}
                  strokeWidth={2.25}
                  fill={BALANCE}
                  fillOpacity={0.08}
                  dot={false}
                  activeDot={{ r: 4.5, strokeWidth: 2, fill: PANEL, stroke: BALANCE }}
                  connectNulls={false}
                  isAnimationActive={false}
                />
              </>
            ) : (
              <>
                <Area
                  type="monotone"
                  dataKey="equity"
                  stroke={EQUITY}
                  strokeWidth={2.25}
                  fill={EQUITY}
                  fillOpacity={0.1}
                  dot={false}
                  activeDot={{ r: 4.5, strokeWidth: 2, fill: PANEL, stroke: EQUITY }}
                  isAnimationActive={false}
                />
                <Line type="stepAfter" dataKey="value" stroke={CHART_GOLD} strokeWidth={2} dot={false} activeDot={false} isAnimationActive={false} />
              </>
            )}

            {todayDate && (
              <ReferenceLine
                x={todayDate}
                stroke={CHART_AXIS}
                strokeDasharray="2 3"
                label={{ value: 'Today', position: 'top', fontSize: 10, fontWeight: 600, fill: CHART_AXIS }}
              />
            )}
            {activeView === 'balance' && payoffDate && (
              <ReferenceLine
                x={payoffDate}
                stroke={BALANCE}
                strokeOpacity={0.6}
                strokeDasharray="2 3"
                label={{ value: 'Payoff', position: 'top', fontSize: 10, fontWeight: 600, fill: CHART_AXIS }}
              />
            )}
          </ComposedChart>
        </ResponsiveContainer>
        {activeView === 'equity' && (
          <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">
            Future equity assumes the value stays at your latest estimate.
          </p>
        )}
      </div>
    </section>
  );
}
