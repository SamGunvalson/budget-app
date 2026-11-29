import { useId, useState } from 'react';
import Button from '../common/Button';
import SegmentedControl from '../common/SegmentedControl';
import { formatCurrency, formatDate, getTodayString } from '../../utils/helpers';
import { parseMoneyInput } from '../../utils/homeTracking';
import { monthlyHoldingCost } from '../../utils/amortization';
import { errorClass, inputClass, labelClass, panelClass, sectionLabelClass } from './homeFormat';

/** Per-list wording and how an entry's amount is stored. */
const LISTS = {
  valuations: {
    label: 'Valuations',
    shortLabel: 'Value',
    amountKey: 'value',
    amountLabel: 'Estimated value',
    notePlaceholder: 'e.g. Zillow, appraisal',
    empty: 'No valuations yet. Add an estimate whenever you check one.',
  },
  balance_checkpoints: {
    label: 'Statement balances',
    shortLabel: 'Statements',
    amountKey: 'balance',
    amountLabel: 'Principal balance',
    allowZero: true,
    empty: 'Add the principal balance from a statement now and then. The projection re-anchors to it.',
  },
  extra_payments: {
    label: 'Extra payments',
    shortLabel: 'Extra',
    amountKey: 'amount',
    amountLabel: 'Extra principal',
    notePlaceholder: 'e.g. bonus',
    empty: 'One-off principal payments go here. Set a recurring extra amount in Edit home.',
  },
  costs: { label: 'Cost changes', shortLabel: 'Costs' },
};

/**
 * Date + amount (+ note) entry form, used inline and in the quick
 * "Add valuation" dialog.
 */
export function HomeEntryForm({ list, onAdd, onCancel, autoFocus = false }) {
  const spec = LISTS[list];
  // Unique per instance: the inline form and the quick-add dialog can both be mounted.
  const uid = `${list}-${useId()}`;
  const [date, setDate] = useState(getTodayString());
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function handleSubmit(e) {
    e.preventDefault();
    const { cents, error: parseError } = parseMoneyInput(amount);
    if (!date) return setError('Enter a date.');
    if (parseError) return setError(parseError);
    if (cents == null || (cents === 0 && !spec.allowZero)) {
      return setError(`Enter ${spec.allowZero ? 'an amount of zero or more' : 'an amount above zero'}.`);
    }
    setError('');
    setSaving(true);
    try {
      await onAdd({ date, [spec.amountKey]: cents, ...(spec.notePlaceholder ? { note: note.trim() } : {}) });
      setAmount('');
      setNote('');
    } catch (err) {
      setError(err?.message || 'Failed to save.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-2">
      {/* A wrapping row rather than container queries: the same form renders
          inline in the history card and inside the narrow quick-add dialog,
          and container queries in a top-layer <dialog> can match the wrong
          width in some browsers. Fields wrap to the next line as space runs out. */}
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-36 flex-1 basis-36">
          <label htmlFor={`${uid}-date`} className={labelClass}>Date</label>
          <input id={`${uid}-date`} type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputClass} />
        </div>
        <div className="min-w-40 flex-1 basis-40">
          <label htmlFor={`${uid}-amount`} className={labelClass}>{spec.amountLabel}</label>
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-stone-400">$</span>
            <input
              id={`${uid}-amount`}
              type="text"
              inputMode="decimal"
              autoComplete="off"
              autoFocus={autoFocus}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className={`${inputClass} pl-7`}
            />
          </div>
        </div>
        {spec.notePlaceholder && (
          <div className="min-w-48 flex-[2] basis-56">
            <label htmlFor={`${uid}-note`} className={labelClass}>Note</label>
            <input id={`${uid}-note`} type="text" value={note} onChange={(e) => setNote(e.target.value)} placeholder={spec.notePlaceholder} className={inputClass} />
          </div>
        )}
        <div className="ml-auto flex shrink-0 gap-2">
          {onCancel && <Button variant="secondary" onClick={onCancel}>Cancel</Button>}
          <Button variant="secondary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Add'}</Button>
        </div>
      </div>
      {error && <p className={errorClass}>{error}</p>}
    </form>
  );
}

function DeleteButton({ label, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="rounded-lg p-1.5 text-stone-400 transition-colors hover:bg-stone-100 hover:text-red-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:hover:bg-stone-700 dark:hover:text-red-400"
    >
      <svg aria-hidden="true" className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
        <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </button>
  );
}

/**
 * HomeHistory — tabbed lists of a home's dated entries, newest first, with an
 * inline add form and delete per entry.
 */
export default function HomeHistory({ home, onAdd, onRemove, onEditCosts }) {
  const lists = home.mortgage ? ['valuations', 'balance_checkpoints', 'extra_payments', 'costs'] : ['valuations', 'costs'];
  const [selected, setSelected] = useState('valuations');
  const active = lists.includes(selected) ? selected : 'valuations';
  const spec = LISTS[active];
  const source = LISTS[active].amountKey ? (active === 'valuations' ? home.valuations : home.mortgage?.[active]) : home.costs;
  const entries = [...(source ?? [])].reverse();

  return (
    <section aria-labelledby="home-history-title" className="space-y-2">
      <h2 id="home-history-title" className={sectionLabelClass}>History</h2>
      <div className={panelClass}>
        <SegmentedControl
          size="sm"
          ariaLabel="History list"
          options={lists.map((key) => ({ value: key, label: LISTS[key].label, shortLabel: LISTS[key].shortLabel }))}
          value={active}
          onChange={setSelected}
        />

        <div className="mt-4">
          {active === 'costs' ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-stone-500 dark:text-stone-400">Each change to taxes, insurance, PMI or HOA, by effective date.</p>
              <Button variant="secondary" size="sm" onClick={onEditCosts}>Update costs</Button>
            </div>
          ) : (
            <HomeEntryForm key={active} list={active} onAdd={(entry) => onAdd(active, entry)} />
          )}
        </div>

        {entries.length === 0 ? (
          <p className="mt-4 text-sm text-stone-500 dark:text-stone-400">
            {spec.empty ?? 'No cost entries yet. Add them in Edit home.'}
          </p>
        ) : (
          <ul className="mt-4 divide-y divide-stone-200/60 dark:divide-stone-700/60">
            {entries.map((entry) =>
              active === 'costs' ? (
                <li key={entry.id} className="flex items-start justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-stone-900 dark:text-stone-100">From {formatDate(entry.effective_date)}</p>
                    <p className="text-xs text-stone-500 dark:text-stone-400">
                      Tax {formatCurrency(entry.property_tax_annual)}/yr · Insurance {formatCurrency(entry.insurance_annual)}/yr
                      {entry.pmi_monthly > 0 && ` · PMI ${formatCurrency(entry.pmi_monthly)}/mo`}
                      {entry.hoa_monthly > 0 && ` · HOA ${formatCurrency(entry.hoa_monthly)}/mo`}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm tabular-nums text-stone-700 dark:text-stone-200">
                      {formatCurrency(monthlyHoldingCost(entry) + entry.pmi_monthly)}/mo
                    </span>
                    <DeleteButton label={`Delete costs from ${formatDate(entry.effective_date)}`} onClick={() => onRemove('costs', entry.id)} />
                  </div>
                </li>
              ) : (
                <li key={entry.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-stone-900 dark:text-stone-100">{formatDate(entry.date)}</p>
                    {entry.note && <p className="truncate text-xs text-stone-500 dark:text-stone-400">{entry.note}</p>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm tabular-nums text-stone-900 dark:text-stone-100">{formatCurrency(entry[spec.amountKey])}</span>
                    <DeleteButton label={`Delete ${spec.amountLabel.toLowerCase()} from ${formatDate(entry.date)}`} onClick={() => onRemove(active, entry.id)} />
                  </div>
                </li>
              ),
            )}
          </ul>
        )}
      </div>
    </section>
  );
}
