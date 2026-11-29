import { formatCurrency, maskAccountName } from '../../utils/helpers';
import { PAYMENT_PARTS, formatDuration, formatMonth, panelClass, sectionLabelClass } from './homeFormat';

const signed = (cents) => `${cents < 0 ? '−' : ''}${formatCurrency(Math.abs(cents))}`;

function Stat({ label, value, hint }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-[#d8e9d8]">{label}</dt>
      <dd className="mt-1 text-xl font-bold tabular-nums">{value}</dd>
      {hint && <dd className="mt-0.5 text-xs text-[#daeadc]">{hint}</dd>}
    </div>
  );
}

function Fact({ label, value, hint, tone }) {
  return (
    <div>
      <dt className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</dt>
      <dd className={`mt-0.5 text-lg font-semibold tabular-nums ${tone ?? 'text-stone-900 dark:text-stone-100'}`}>{value}</dd>
      {hint && <dd className="text-xs text-stone-500 dark:text-stone-400">{hint}</dd>}
    </div>
  );
}

/** Stacked bar + legend for one month's full housing payment. */
function PaymentBreakdown({ payment, postPayoffMonthly }) {
  const parts = PAYMENT_PARTS.map((p) => ({ ...p, amount: payment[p.key] ?? 0 })).filter((p) => p.amount > 0);
  const total = payment.total;
  return (
    <section aria-labelledby="home-payment-title" className="space-y-2">
      <h2 id="home-payment-title" className={sectionLabelClass}>
        Next payment · {formatMonth(payment.date)}
      </h2>
      <div className={panelClass}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="font-display text-3xl font-normal tabular-nums text-stone-900 dark:text-stone-100">
            {formatCurrency(total)}
          </p>
          <p className="text-xs text-stone-500 dark:text-stone-400">
            P&amp;I {formatCurrency(payment.payment)} · escrow & fees {formatCurrency(payment.tax + payment.insurance + payment.pmi + payment.hoa)}
          </p>
        </div>
        {total > 0 && (
          <div aria-hidden="true" className="mt-4 flex h-3 overflow-hidden rounded-full bg-stone-100 dark:bg-stone-700/60">
            {parts.map((p) => (
              <div key={p.key} style={{ width: `${(p.amount / total) * 100}%`, background: p.color }} />
            ))}
          </div>
        )}
        <ul className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          {parts.map((p) => (
            <li key={p.key} className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-2 text-stone-600 dark:text-stone-300">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
                {p.label}
              </span>
              <span className="tabular-nums text-stone-900 dark:text-stone-100">{formatCurrency(p.amount)}</span>
            </li>
          ))}
        </ul>
        {postPayoffMonthly > 0 && (
          <p className="mt-4 border-t border-stone-200/60 pt-3 text-xs text-stone-500 dark:border-stone-700/60 dark:text-stone-400">
            After payoff, taxes, insurance and HOA continue at about{' '}
            <span className="font-semibold text-stone-700 dark:text-stone-200">{formatCurrency(postPayoffMonthly)}/mo</span>
            {' '}at today&apos;s rates.
          </p>
        )}
      </div>
    </section>
  );
}

/**
 * HomeSummary — forest card with equity, value, balance and LTV; a payoff
 * panel; and the next payment's full breakdown. Never part of net worth.
 */
export default function HomeSummary({ home, projection, whatIfActive = false }) {
  const p = projection;
  const early = p.monthsSaved;

  return (
    <div className="space-y-4">
      <section aria-label="Home equity" className="rounded-2xl bg-forest p-6 text-[#fbfcf2] shadow-lg shadow-stone-900/10 sm:p-7">
        <div className="flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#d8e9d8]">
              {maskAccountName(home.name)} · equity
            </p>
            <p className={`mt-1.5 font-display text-5xl font-normal leading-none tracking-tight sm:text-6xl ${p.equity < 0 ? 'text-[#f5b887]' : ''}`}>
              {p.equity != null ? signed(p.equity) : '—'}
            </p>
            <p className="mt-2 text-sm text-[#daeadc]">Tracked separately, not included in net worth</p>
          </div>
          <dl className="flex flex-wrap gap-x-8 gap-y-4">
            <Stat label="Est. value" value={p.currentValue != null ? formatCurrency(p.currentValue) : '—'} />
            {p.hasMortgage && <Stat label="Mortgage" value={formatCurrency(p.currentBalance)} />}
            {p.hasMortgage && p.ltvPct != null && <Stat label="LTV" value={`${p.ltvPct.toFixed(1)}%`} />}
          </dl>
        </div>
      </section>

      {p.hasMortgage && (
        <div className={panelClass}>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-4">
            <Fact
              label={whatIfActive ? 'Payoff (what-if)' : 'Payoff'}
              value={p.neverPaysOff ? 'Never' : p.beyondHorizon ? `After ${formatMonth(p.horizonDate)}` : formatMonth(p.payoffDate)}
              tone={p.neverPaysOff ? 'text-red-600 dark:text-red-400' : p.beyondHorizon ? 'text-orange-600 dark:text-orange-400' : undefined}
              hint={
                p.neverPaysOff
                  ? 'Payment is below the interest due'
                  : p.beyondHorizon
                    ? 'Beyond the 50-year projection. Check the monthly payment.'
                    : early > 0
                    ? `${formatDuration(early)} early`
                    : early < 0
                      ? `${formatDuration(early)} behind schedule`
                      : `${p.paymentsRemaining} payments left`
              }
            />
            <Fact label="Principal paid" value={formatCurrency(p.principalPaid)} hint={`of ${formatCurrency(home.mortgage.original_principal)}`} />
            <Fact
              label="Interest remaining"
              value={formatCurrency(p.interestRemaining)}
              hint={p.interestSaved > 0 ? `${formatCurrency(p.interestSaved)} saved vs. schedule` : `${formatCurrency(p.interestPaid)} paid so far`}
            />
            {p.pmiAutoEndDate ? (
              <Fact
                label="PMI ends"
                value={formatMonth(p.pmiAutoEndDate)}
                hint={p.pmiRequestDate ? `Can request removal ${formatMonth(p.pmiRequestDate)}` : 'Automatic at 78% LTV'}
              />
            ) : (
              <Fact label="Original payoff" value={formatMonth(p.contractPayoffDate)} hint="On the original schedule" />
            )}
          </dl>
        </div>
      )}

      {p.nextPayment && (
        <PaymentBreakdown payment={p.nextPayment} postPayoffMonthly={p.postPayoffMonthly} />
      )}
      {!p.nextPayment && p.holdingMonthly > 0 && (
        <div className={`${panelClass} text-sm text-stone-600 dark:text-stone-300`}>
          Taxes, insurance and HOA run about{' '}
          <span className="font-semibold text-stone-900 dark:text-stone-100">{formatCurrency(p.holdingMonthly)}/mo</span>.
        </div>
      )}
    </div>
  );
}
