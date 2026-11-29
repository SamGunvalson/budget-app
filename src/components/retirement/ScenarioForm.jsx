import { useState } from 'react';
import Button from '../common/Button';
import { Field, Fieldset, MoneyInput } from '../common/FormFields';
import { formatCurrency } from '../../utils/helpers';
import { newId } from '../../utils/ids';
import { parseMoneyInput } from '../../utils/homeTracking';
import { INCOME_KINDS, SPENDING_MODELS, WITHDRAWAL_STRATEGIES, defaultModel, formatBp, parsePercentToBp } from '../../utils/retirementPlan';
import { FILL_TARGETS } from '../../data/taxTables';
import { centsToField, inputClass } from './retirementFormat';

const MODEL_PARAMS = {
  percent: [
    { key: 'rate_bp', label: 'Withdraw each year', suffix: '%', bp: true, hint: 'Share of the current balance' },
    { key: 'floor_pct', label: 'Never spend below', suffix: '%', hint: 'Of your target spending' },
  ],
  guardrails: [
    { key: 'band_pct', label: 'Guardrail band', suffix: '%', hint: 'How far the withdrawal rate may drift before adjusting' },
    { key: 'adjust_pct', label: 'Adjust by', suffix: '%', hint: 'Spending cut or raise when it does' },
    { key: 'floor_pct', label: 'Never spend below', suffix: '%', hint: 'Of your target spending' },
  ],
};

const smallInput = inputClass.replace('px-4', 'px-3');

/**
 * Create / edit a retirement scenario.
 *
 * Props:
 *  - scenario: existing scenario (or a new one from newScenario())
 *  - isNew: boolean
 *  - hasPartner: boolean (shows the owner column for income streams)
 *  - taxEnabled: boolean (shows the withdrawal strategy)
 *  - actuals: { spending, savings, monthsOfData } for the "blank uses…" hints
 *  - onSave(scenario) → Promise
 *  - onDelete(): optional
 *  - onCancel()
 */
export default function ScenarioForm({ scenario, isNew, hasPartner, taxEnabled, actuals, onSave, onDelete, onCancel }) {
  const [form, setForm] = useState(() => ({
    name: scenario.name,
    spending: centsToField(scenario.annual_spending),
    savings: centsToField(scenario.annual_savings),
    retire_age: scenario.retire_age?.toString() ?? '',
    model: scenario.spending_model,
    modelText: Object.fromEntries(
      Object.entries(scenario.spending_model)
        .filter(([k]) => k !== 'type')
        .map(([k, v]) => [k, k.endsWith('_bp') ? formatBp(v) : String(v)]),
    ),
    strategy: scenario.withdrawal_strategy.type,
    bracket: scenario.withdrawal_strategy.bracket_top ?? '12',
    streams: scenario.income_streams.map((s) => ({ ...s, annualText: centsToField(s.annual), startText: String(s.start_age) })),
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  const chooseModel = (type) => {
    const model = defaultModel(type);
    setForm((f) => ({
      ...f,
      model,
      modelText: Object.fromEntries(Object.entries(model).filter(([k]) => k !== 'type').map(([k, v]) => [k, k.endsWith('_bp') ? formatBp(v) : String(v)])),
    }));
  };
  const setStream = (id, patch) => setForm((f) => ({ ...f, streams: f.streams.map((s) => (s.id === id ? { ...s, ...patch } : s)) }));
  const addStream = () =>
    setForm((f) => ({
      ...f,
      streams: [...f.streams, { id: newId(), name: 'Social Security', owner: 'me', startText: '67', annualText: '', inflation_adjusted: true, kind: 'social_security' }],
    }));
  const removeStream = (id) => setForm((f) => ({ ...f, streams: f.streams.filter((s) => s.id !== id) }));

  async function handleSubmit(e) {
    e.preventDefault();
    const found = {};
    const money = (text, key) => {
      const parsed = parseMoneyInput(text);
      if (parsed.error) found[key] = parsed.error;
      return parsed.cents;
    };
    const spending = money(form.spending, 'spending');
    const savings = money(form.savings, 'savings');
    let retire = null;
    if (form.retire_age.trim()) {
      retire = /^\d+$/.test(form.retire_age.trim()) ? Number(form.retire_age.trim()) : NaN;
      if (!(retire >= 18 && retire <= 100)) found.retire_age = 'Enter an age from 18 to 100, or leave blank.';
    }
    const model = { type: form.model.type };
    for (const p of MODEL_PARAMS[model.type] ?? []) {
      const text = form.modelText[p.key] ?? '';
      const value = p.bp ? parsePercentToBp(text) : /^\d+$/.test(text.trim()) ? Number(text.trim()) : null;
      if (value == null || value < 0) found[p.key] = 'Enter a number.';
      model[p.key] = value;
    }
    const streams = form.streams.map((s) => {
      const annual = money(s.annualText, `stream_${s.id}`);
      const start = /^\d+$/.test(s.startText.trim()) ? Number(s.startText.trim()) : null;
      if (start == null || start > 100) found[`stream_${s.id}`] = 'Enter a start age.';
      if (!annual) found[`stream_${s.id}`] ??= 'Enter the yearly amount.';
      return { id: s.id, name: s.name.trim() || 'Income', owner: s.owner, start_age: start ?? 0, annual: annual ?? 0, inflation_adjusted: s.inflation_adjusted, kind: s.kind };
    });
    if (!form.name.trim()) found.name = 'Give the scenario a name.';
    setErrors(found);
    if (Object.keys(found).length) return;

    setSaving(true);
    setSubmitError('');
    try {
      await onSave({
        ...scenario,
        name: form.name.trim(),
        annual_spending: spending,
        annual_savings: savings,
        retire_age: retire,
        spending_model: model,
        withdrawal_strategy: form.strategy === 'conventional' ? { type: 'conventional' } : { type: form.strategy, bracket_top: form.bracket },
        income_streams: streams,
      });
    } catch (err) {
      setSubmitError(err?.message || 'Failed to save the scenario.');
      setSaving(false);
    }
  }

  const fromHistory = actuals.monthsOfData > 0 ? `your last ${actuals.monthsOfData < 12 ? `${actuals.monthsOfData} months, annualized` : '12 months'}` : 'your transactions (none yet)';

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      {submitError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
          {submitError}
        </div>
      )}

      <Field id="sc-name" label="Name" error={errors.name}>
        <input id="sc-name" type="text" value={form.name} onChange={(e) => set('name')(e.target.value)} placeholder="e.g. Lean FIRE at 45" className={inputClass} />
      </Field>

      <Fieldset legend="Money">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="sc-spending" label="Spending in retirement, after tax (per year)" error={errors.spending}
            hint={`Blank uses ${fromHistory}: ${formatCurrency(actuals.spending, 'USD', { hideCents: true })}`}>
            <MoneyInput id="sc-spending" value={form.spending} onChange={set('spending')} placeholder={centsToField(actuals.spending) || '0'} />
          </Field>
          <Field id="sc-savings" label="Invested per year until then" error={errors.savings}
            hint={`Blank uses ${fromHistory}: ${formatCurrency(actuals.savings, 'USD', { hideCents: true })}. Add payroll 401(k) contributions if they skip your accounts.`}>
            <MoneyInput id="sc-savings" value={form.savings} onChange={set('savings')} placeholder={centsToField(actuals.savings) || '0'} />
          </Field>
          <Field id="sc-retire" label="Retire at age" error={errors.retire_age} hint="Blank finds the earliest age that meets your target">
            <input id="sc-retire" type="text" inputMode="numeric" value={form.retire_age} onChange={(e) => set('retire_age')(e.target.value)} placeholder="Earliest safe" className={inputClass} />
          </Field>
        </div>
      </Fieldset>

      <Fieldset legend="Spending in retirement">
        <div role="radiogroup" aria-label="Spending model" className="grid gap-2 sm:grid-cols-3">
          {Object.entries(SPENDING_MODELS).map(([type, m]) => {
            const selected = form.model.type === type;
            return (
              <button
                key={type}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => chooseModel(type)}
                className={`rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                  selected
                    ? 'border-stone-900 bg-stone-50 dark:border-stone-100 dark:bg-stone-700/40'
                    : 'border-stone-200/60 hover:bg-stone-50 dark:border-stone-700/60 dark:hover:bg-stone-700/30'
                }`}
              >
                <span className="block text-sm font-semibold text-stone-900 dark:text-stone-100">{m.label}</span>
                <span className="mt-0.5 block text-xs text-stone-500 dark:text-stone-400">{m.hint}</span>
              </button>
            );
          })}
        </div>
        {MODEL_PARAMS[form.model.type] && (
          <div className="grid gap-4 sm:grid-cols-3">
            {MODEL_PARAMS[form.model.type].map((p) => (
              <Field key={p.key} id={`sc-${p.key}`} label={p.label} error={errors[p.key]} hint={p.hint}>
                <div className="relative">
                  <input
                    id={`sc-${p.key}`}
                    type="text"
                    inputMode="decimal"
                    value={form.modelText[p.key] ?? ''}
                    onChange={(e) => setForm((f) => ({ ...f, modelText: { ...f.modelText, [p.key]: e.target.value } }))}
                    className={`${inputClass} pr-8`}
                  />
                  <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-stone-400">{p.suffix}</span>
                </div>
              </Field>
            ))}
          </div>
        )}
      </Fieldset>

      {taxEnabled && (
        <Fieldset legend="Withdrawals & taxes">
          <div role="radiogroup" aria-label="Withdrawal strategy" className="grid gap-2 sm:grid-cols-3">
            {Object.entries(WITHDRAWAL_STRATEGIES).map(([type, w]) => {
              const selected = form.strategy === type;
              return (
                <button
                  key={type}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => set('strategy')(type)}
                  className={`rounded-xl border p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 ${
                    selected
                      ? 'border-stone-900 bg-stone-50 dark:border-stone-100 dark:bg-stone-700/40'
                      : 'border-stone-200/60 hover:bg-stone-50 dark:border-stone-700/60 dark:hover:bg-stone-700/30'
                  }`}
                >
                  <span className="block text-sm font-semibold text-stone-900 dark:text-stone-100">{w.label}</span>
                  <span className="mt-0.5 block text-xs text-stone-500 dark:text-stone-400">{w.hint}</span>
                </button>
              );
            })}
          </div>
          {form.strategy !== 'conventional' && (
            <Field id="sc-bracket" label={form.strategy === 'ladder' ? 'Convert each year up to' : 'Draw Traditional each year up to'}
              hint="Bracket filling starts at 59½; before then, early Traditional withdrawals carry the 10% penalty">
              <select id="sc-bracket" value={form.bracket} onChange={(e) => set('bracket')(e.target.value)} className={inputClass}>
                {Object.entries(FILL_TARGETS).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
              </select>
            </Field>
          )}
          <p className="text-xs text-stone-500 dark:text-stone-400">
            Spending is what you get to spend after tax; withdrawals are grossed up to pay the tax.
          </p>
        </Fieldset>
      )}

      <Fieldset legend="Social Security & pensions">
        <p className="-mt-1 text-xs text-stone-500 dark:text-stone-400">
          Yearly amounts in today&apos;s dollars. Your Social Security estimate is at ssa.gov/myaccount.
          These reduce what you draw from the portfolio once they start.
        </p>
        {form.streams.length > 0 && (
          <ul className="space-y-3">
            {form.streams.map((s) => (
              <li key={s.id} className="rounded-xl border border-stone-200/60 p-3 dark:border-stone-700/60">
                <div className="grid gap-2 sm:grid-cols-[1fr_auto_5rem_8rem_auto] sm:items-center">
                  <input aria-label="Income name" type="text" value={s.name} onChange={(e) => setStream(s.id, { name: e.target.value })} className={smallInput} />
                  {hasPartner ? (
                    <select aria-label="Whose income" value={s.owner} onChange={(e) => setStream(s.id, { owner: e.target.value })} className={smallInput}>
                      <option value="me">Me</option>
                      <option value="partner">Partner</option>
                    </select>
                  ) : <span className="hidden sm:block" />}
                  <input aria-label="Starts at age" type="text" inputMode="numeric" value={s.startText} onChange={(e) => setStream(s.id, { startText: e.target.value })} placeholder="Age" className={smallInput} />
                  <MoneyInput id={`sc-stream-${s.id}`} aria-label="Yearly amount" value={s.annualText} onChange={(v) => setStream(s.id, { annualText: v })} placeholder="Per year" />
                  <Button variant="ghost" size="sm" onClick={() => removeStream(s.id)} aria-label={`Remove ${s.name || 'income'}`}>Remove</Button>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2">
                {taxEnabled && (
                  <select aria-label="Tax treatment" value={s.kind} onChange={(e) => setStream(s.id, { kind: e.target.value })} className={`${smallInput.replace('w-full ', '')} w-auto text-xs`}>
                    {Object.entries(INCOME_KINDS).map(([k, label]) => <option key={k} value={k}>{label}</option>)}
                  </select>
                )}
                <label className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
                  <input type="checkbox" checked={s.inflation_adjusted} onChange={(e) => setStream(s.id, { inflation_adjusted: e.target.checked })} className="h-4 w-4 rounded border-stone-300 accent-amber-500" />
                  Rises with inflation (Social Security does; most pensions don&apos;t)
                </label>
                </div>
                {errors[`stream_${s.id}`] && <p className="mt-1 text-xs text-red-500">{errors[`stream_${s.id}`]}</p>}
              </li>
            ))}
          </ul>
        )}
        <Button variant="secondary" size="sm" onClick={addStream}>Add income</Button>
      </Fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div>
          {!isNew && onDelete && (
            confirmDelete ? (
              <span className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-300">
                Delete this scenario?
                <Button variant="danger" size="sm" onClick={onDelete}>Delete</Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>Delete scenario</Button>
            )
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : isNew ? 'Add scenario' : 'Save scenario'}</Button>
        </div>
      </div>
    </form>
  );
}
