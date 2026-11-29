import { useMemo, useState } from 'react';
import Button from '../common/Button';
import { formatCurrency, getTodayString } from '../../utils/helpers';
import { computeMonthlyPI, costsAt } from '../../utils/amortization';
import { formatRate, parseMoneyInput, parseRateInput, validateHome } from '../../utils/homeTracking';
import { centsToField, errorClass, inputClass, labelClass } from './homeFormat';

// Money fields: blank is allowed (null, or 0 where noted); anything that
// isn't a plain amount is a field error, never a silent zero.
const MONEY_FIELDS = [
  'purchase_price', 'original_principal', 'monthly_pi_override', 'extra_monthly',
  'property_tax_annual', 'insurance_annual', 'pmi_monthly', 'hoa_monthly',
];

function Field({ id, label, error, hint, children }) {
  return (
    <div>
      <label htmlFor={id} className={labelClass}>{label}</label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{hint}</p>}
      {error && <p className={errorClass}>{error}</p>}
    </div>
  );
}

function MoneyInput({ id, value, onChange, placeholder = '0.00', ...rest }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-stone-400">$</span>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        className={`${inputClass} pl-7`}
        {...rest}
      />
    </div>
  );
}

function Fieldset({ legend, children, aside }) {
  return (
    <fieldset className="space-y-4 rounded-xl border border-stone-200/60 p-4 dark:border-stone-700/60">
      <legend className="px-1 text-sm font-semibold text-stone-800 dark:text-stone-200">{legend}</legend>
      {aside}
      {children}
    </fieldset>
  );
}

/**
 * Setup / edit form for a tracked home: purchase details, fixed-rate loan
 * terms and current housing costs. Changed costs are saved as a new dated
 * entry (see recordCosts) so history keeps the old amounts.
 *
 * Props:
 *  - home: existing home or null for a new one
 *  - onSave(home, costs) → Promise
 *  - onDelete(): optional, shown when editing
 *  - onCancel()
 */
export default function HomeSetupForm({ home, onSave, onDelete, onCancel }) {
  const today = getTodayString();
  const m = home?.mortgage;
  const currentCost = costsAt(home?.costs, today);

  const [form, setForm] = useState(() => ({
    name: home?.name ?? '',
    purchase_date: home?.purchase_date ?? '',
    purchase_price: centsToField(home?.purchase_price),
    hasMortgage: home ? Boolean(m) : true,
    original_principal: centsToField(m?.original_principal),
    rate: formatRate(m?.annual_rate_milli),
    term_years: m?.term_months ? String(Number((m.term_months / 12).toFixed(2))) : '30',
    first_payment_date: m?.first_payment_date ?? '',
    monthly_pi_override: centsToField(m?.monthly_pi_override),
    extra_monthly: m?.extra_monthly ? centsToField(m.extra_monthly) : '',
    extra_monthly_start: m?.extra_monthly_start ?? '',
    cost_effective_date: today,
    property_tax_annual: centsToField(currentCost?.property_tax_annual),
    insurance_annual: centsToField(currentCost?.insurance_annual),
    pmi_monthly: currentCost?.pmi_monthly ? centsToField(currentCost.pmi_monthly) : '',
    hoa_monthly: currentCost?.hoa_monthly ? centsToField(currentCost.hoa_monthly) : '',
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));
  const setFromEvent = (key) => (e) => set(key)(e.target.type === 'checkbox' ? e.target.checked : e.target.value);

  const termMonths = Math.round(Number(form.term_years) * 12) || 0;
  const rateMilli = parseRateInput(form.rate);
  const computedPI = useMemo(
    () => computeMonthlyPI(parseMoneyInput(form.original_principal).cents ?? 0, rateMilli ?? 0, termMonths),
    [form.original_principal, rateMilli, termMonths],
  );

  async function handleSubmit(e) {
    e.preventDefault();
    const money = {};
    const moneyErrors = {};
    for (const key of MONEY_FIELDS) {
      // PMI is hidden (and ignored) without a mortgage.
      const parsed = parseMoneyInput(key === 'pmi_monthly' && !form.hasMortgage ? '' : form[key]);
      if (parsed.error) moneyErrors[key] = parsed.error;
      money[key] = parsed.cents ?? null;
    }
    const zeroIfBlank = (key) => money[key] ?? 0;
    const next = {
      ...(home ?? {}),
      name: form.name.trim(),
      purchase_date: form.purchase_date || null,
      purchase_price: money.purchase_price,
      mortgage: form.hasMortgage
        ? {
            ...(m ?? {}),
            original_principal: zeroIfBlank('original_principal'),
            annual_rate_milli: rateMilli ?? -1,
            term_months: termMonths,
            first_payment_date: form.first_payment_date || null,
            monthly_pi_override: money.monthly_pi_override,
            extra_monthly: zeroIfBlank('extra_monthly'),
            extra_monthly_start: form.extra_monthly_start || null,
          }
        : null,
    };
    // Unparseable amounts win over range checks on the same field.
    const found = { ...validateHome(next), ...moneyErrors };
    if (!form.cost_effective_date) found.cost_effective_date = 'Enter when these costs took effect.';
    setErrors(found);
    if (Object.keys(found).length) return;

    setSaving(true);
    setSubmitError('');
    try {
      await onSave(next, {
        effective_date: form.cost_effective_date,
        property_tax_annual: zeroIfBlank('property_tax_annual'),
        insurance_annual: zeroIfBlank('insurance_annual'),
        pmi_monthly: zeroIfBlank('pmi_monthly'),
        hoa_monthly: zeroIfBlank('hoa_monthly'),
      });
    } catch (err) {
      setSubmitError(err?.message || 'Failed to save home.');
      setSaving(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5" noValidate>
      {submitError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
          {submitError}
        </div>
      )}

      <p className="text-xs text-stone-500 dark:text-stone-400">
        Your home and mortgage are tracked here only and never count toward net worth. Don&apos;t also add the
        mortgage as an account, or it will.
      </p>

      <Fieldset legend="Home">
        <Field id="home-name" label="Name" error={errors.name}>
          <input id="home-name" type="text" value={form.name} onChange={setFromEvent('name')} placeholder="e.g. Maple St" className={inputClass} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="home-purchase-date" label="Purchase date">
            <input id="home-purchase-date" type="date" value={form.purchase_date} onChange={setFromEvent('purchase_date')} className={inputClass} />
          </Field>
          <Field id="home-purchase-price" label="Purchase price" error={errors.purchase_price} hint="Used as the original value for PMI and as the first valuation">
            <MoneyInput id="home-purchase-price" value={form.purchase_price} onChange={set('purchase_price')} />
          </Field>
        </div>
      </Fieldset>

      <Fieldset
        legend="Mortgage"
        aside={(
          <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <input type="checkbox" checked={form.hasMortgage} onChange={setFromEvent('hasMortgage')} className="h-4 w-4 rounded border-stone-300 accent-amber-500" />
            This home has a fixed-rate mortgage
          </label>
        )}
      >
        {form.hasMortgage && (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="home-principal" label="Original loan amount" error={errors.original_principal}>
                <MoneyInput id="home-principal" value={form.original_principal} onChange={set('original_principal')} />
              </Field>
              <Field id="home-rate" label="Interest rate (%)" error={errors.annual_rate_milli}>
                <input id="home-rate" type="text" inputMode="decimal" value={form.rate} onChange={setFromEvent('rate')} placeholder="6.125" className={inputClass} />
              </Field>
              <Field id="home-term" label="Term (years)" error={errors.term_months}>
                <input id="home-term" type="number" min="1" max="50" step="any" value={form.term_years} onChange={setFromEvent('term_years')} className={inputClass} />
              </Field>
              <Field id="home-first-payment" label="First payment date" error={errors.first_payment_date}>
                <input id="home-first-payment" type="date" value={form.first_payment_date} onChange={setFromEvent('first_payment_date')} className={inputClass} />
              </Field>
            </div>
            <Field
              id="home-pi"
              label="Monthly principal & interest"
              error={errors.monthly_pi_override}
              hint={computedPI > 0 ? `Calculated: ${formatCurrency(computedPI)}. Leave blank unless your statement differs.` : 'Leave blank to calculate from the terms above.'}
            >
              <MoneyInput id="home-pi" value={form.monthly_pi_override} onChange={set('monthly_pi_override')} placeholder={computedPI > 0 ? centsToField(computedPI) : '0.00'} />
            </Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="home-extra" error={errors.extra_monthly} label="Extra principal each month" hint="Optional">
                <MoneyInput id="home-extra" value={form.extra_monthly} onChange={set('extra_monthly')} />
              </Field>
              <Field id="home-extra-start" label="Extra principal since" hint="Blank means from the first payment">
                <input id="home-extra-start" type="date" value={form.extra_monthly_start} onChange={setFromEvent('extra_monthly_start')} className={inputClass} />
              </Field>
            </div>
          </>
        )}
      </Fieldset>

      <Fieldset legend="Taxes, insurance & fees">
        <p className="-mt-1 text-xs text-stone-500 dark:text-stone-400">
          When these change, update them here with the new effective date. Earlier amounts are kept for history.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="home-tax" error={errors.property_tax_annual} label="Property tax (per year)">
            <MoneyInput id="home-tax" value={form.property_tax_annual} onChange={set('property_tax_annual')} />
          </Field>
          <Field id="home-insurance" error={errors.insurance_annual} label="Homeowners insurance (per year)">
            <MoneyInput id="home-insurance" value={form.insurance_annual} onChange={set('insurance_annual')} />
          </Field>
          {form.hasMortgage && (
            <Field id="home-pmi" error={errors.pmi_monthly} label="PMI (per month)" hint="Ends automatically at 78% of the original value">
              <MoneyInput id="home-pmi" value={form.pmi_monthly} onChange={set('pmi_monthly')} />
            </Field>
          )}
          <Field id="home-hoa" error={errors.hoa_monthly} label="HOA (per month)">
            <MoneyInput id="home-hoa" value={form.hoa_monthly} onChange={set('hoa_monthly')} />
          </Field>
          <Field id="home-cost-date" label="Effective from" error={errors.cost_effective_date}>
            <input id="home-cost-date" type="date" value={form.cost_effective_date} onChange={setFromEvent('cost_effective_date')} className={inputClass} />
          </Field>
        </div>
      </Fieldset>

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div>
          {home && onDelete && (
            confirmDelete ? (
              <span className="flex items-center gap-2 text-sm text-stone-600 dark:text-stone-300">
                Delete this home and its history?
                <Button variant="danger" size="sm" onClick={onDelete}>Delete</Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Keep</Button>
              </span>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>Delete home</Button>
            )
          )}
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onCancel}>Cancel</Button>
          <Button variant="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : home ? 'Save changes' : 'Start tracking'}</Button>
        </div>
      </div>
    </form>
  );
}
