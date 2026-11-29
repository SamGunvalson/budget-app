import { useState } from 'react';
import Button from '../common/Button';
import { Field, Fieldset, MoneyInput } from '../common/FormFields';
import { formatCurrency, maskAccountName } from '../../utils/helpers';
import { parseMoneyInput } from '../../utils/homeTracking';
import { DEFAULT_ASSUMPTIONS, TREATMENTS, formatBp, parsePercentToBp, treatmentFor, validateSetup } from '../../utils/retirementPlan';
import { INVESTED_TYPES } from '../../hooks/useRetirementActuals';
import { centsToField, inputClass } from './retirementFormat';

const TYPE_LABELS = { retirement: 'Retirement', brokerage: 'Brokerage', savings: 'Savings' };

const sameSet = (a, b) => a.length === b.length && a.every((id) => b.includes(id));

function NumberField({ id, label, value, onChange, error, hint, suffix, placeholder }) {
  return (
    <Field id={id} label={label} error={error} hint={hint}>
      <div className="relative">
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputClass} ${suffix ? 'pr-8' : ''}`}
        />
        {suffix && <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-stone-400">{suffix}</span>}
      </div>
    </Field>
  );
}

const MIX_FIELDS = [
  { key: 'tr', label: 'Traditional' },
  { key: 'ro', label: 'Roth' },
  { key: 'tx', label: 'Taxable' },
  { key: 'hs', label: 'HSA' },
];

const smallInput = inputClass.replace('px-4', 'px-3');

/** Treatment as form text: { treatment, roth_pct, basis_pct } with string percents. */
const treatmentText = (t) => ({ treatment: t.treatment, roth_pct: String(t.roth_pct), basis_pct: String(t.basis_pct) });

/**
 * Tax treatment picker for one account (or the partner's total): the
 * treatment, the Roth share of a Traditional account, and the cost basis of a
 * taxable account or the contribution share of a Roth.
 */
function TreatmentEditor({ id, label, value, onChange, error }) {
  const pctInput = (key, aria) => (
    <div className="relative w-24">
      <input
        type="text"
        inputMode="numeric"
        aria-label={aria}
        value={value[key]}
        onChange={(e) => onChange({ ...value, [key]: e.target.value })}
        className={`${smallInput} pr-7`}
      />
      <span className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-xs text-stone-400">%</span>
    </div>
  );
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
      <select id={id} aria-label={`${label} tax treatment`} value={value.treatment} onChange={(e) => onChange({ ...value, treatment: e.target.value })} className={`${smallInput.replace('w-full ', '')} w-auto`}>
        {Object.entries(TREATMENTS).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
      </select>
      {value.treatment === 'traditional' && <>{pctInput('roth_pct', `${label} Roth share`)}<span>is Roth</span></>}
      {value.treatment === 'taxable' && <>{pctInput('basis_pct', `${label} cost basis`)}<span>is cost basis</span></>}
      {value.treatment === 'roth' && <>{pctInput('basis_pct', `${label} contributions`)}<span>is contributions</span></>}
      {error && <span className="w-full text-red-500">{error}</span>}
    </div>
  );
}

/**
 * Household, included accounts and assumptions for the retirement plan.
 *
 * Props:
 *  - plan: normalized plan
 *  - accounts: candidate accounts (retirement, brokerage, savings) with balances
 *  - currentYear
 *  - onSave(nextPlan) → Promise
 *  - onCancel()
 */
export default function RetirementSetupForm({ plan, accounts, currentYear, onSave, onCancel }) {
  const a = plan.assumptions;
  const p = plan.partner;
  const [form, setForm] = useState(() => ({
    birth_year: plan.me.birth_year?.toString() ?? '',
    end_age: String(plan.me.end_age),
    hasPartner: Boolean(p),
    partner_name: p?.name ?? '',
    partner_birth_year: p?.birth_year?.toString() ?? '',
    partner_end_age: String(p?.end_age ?? 95),
    partner_portfolio: centsToField(p?.portfolio),
    partner_savings: centsToField(p?.annual_savings),
    accountIds: plan.account_ids ?? accounts.filter((x) => INVESTED_TYPES.has(x.type)).map((x) => x.id),
    stock_pct: String(a.stock_pct),
    expense: formatBp(a.expense_bp),
    real_return: formatBp(a.projection_real_return_bp),
    swr: formatBp(a.swr_bp),
    target: String(plan.target_success_pct),
    taxEnabled: plan.tax.enabled,
    filing: plan.tax.filing_status ?? 'auto',
    state_rate: formatBp(plan.tax.state_rate_bp),
    treatments: Object.fromEntries(accounts.map((a) => [a.id, treatmentText(treatmentFor(plan, a))])),
    partner_treatment: treatmentText(plan.tax.partner_treatment),
    mixMode: plan.tax.contribution_mix ? 'custom' : 'auto',
    mix: Object.fromEntries(MIX_FIELDS.map(({ key }) => [key, String(plan.tax.contribution_mix?.[key] ?? 0)])),
  }));
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const set = (key) => (value) => setForm((f) => ({ ...f, [key]: value }));

  const toggleAccount = (id) =>
    setForm((f) => ({ ...f, accountIds: f.accountIds.includes(id) ? f.accountIds.filter((x) => x !== id) : [...f.accountIds, id] }));

  async function handleSubmit(e) {
    e.preventDefault();
    const found = {};
    const int = (key) => (/^\d+$/.test(form[key].trim()) ? Number(form[key].trim()) : null);
    const pct = (key, lo, hi, label) => {
      const bp = parsePercentToBp(form[key]);
      if (bp == null || bp < lo * 100 || bp > hi * 100) found[key] = `Enter ${label} between ${lo}% and ${hi}%.`;
      return bp;
    };
    const money = (key) => {
      const parsed = parseMoneyInput(form[key]);
      if (parsed.error) found[key] = parsed.error;
      return parsed.cents ?? 0;
    };

    const pctInt = (text) => (/^\d+$/.test(String(text).trim()) ? Number(String(text).trim()) : null);
    const parseTreatment = (t, key) => {
      const roth = pctInt(t.roth_pct);
      const basis = pctInt(t.basis_pct);
      if ((t.treatment === 'traditional' && (roth == null || roth > 100)) || (t.treatment !== 'traditional' && t.treatment !== 'hsa' && (basis == null || basis > 100))) {
        found[key] = 'Enter whole percentages from 0 to 100.';
      }
      return { treatment: t.treatment, roth_pct: roth ?? 0, basis_pct: basis ?? 100 };
    };
    const buildTax = () => {
      const accountsTax = { ...plan.tax.accounts };
      for (const a of accounts) {
        if (!form.accountIds.includes(a.id)) continue;
        const t = form.treatments[a.id] ?? treatmentText(treatmentFor(plan, a));
        accountsTax[a.id] = parseTreatment(t, `treat_${a.id}`);
      }
      let mix = null;
      if (form.mixMode === 'custom') {
        mix = Object.fromEntries(MIX_FIELDS.map(({ key }) => [key, pctInt(form.mix[key]) ?? -1]));
        if (Object.values(mix).some((v) => v < 0) || Object.values(mix).reduce((a, b) => a + b, 0) !== 100) {
          found.mix = 'Enter whole percentages that add up to 100.';
        }
      }
      const stateBp = parsePercentToBp(form.state_rate || '0');
      if (stateBp == null || stateBp < 0 || stateBp > 1500) found.state_rate = 'Enter a rate between 0% and 15%.';
      return {
        enabled: form.taxEnabled,
        filing_status: form.filing === 'auto' ? null : form.filing,
        state_rate_bp: stateBp ?? 0,
        accounts: accountsTax,
        partner_treatment: form.hasPartner ? parseTreatment(form.partner_treatment, 'partner_treatment') : plan.tax.partner_treatment,
        contribution_mix: mix,
      };
    };

    const stock = int('stock_pct');
    if (stock == null || stock > 100) found.stock_pct = 'Enter a whole number from 0 to 100.';
    const target = int('target');
    if (target == null || target < 50 || target > 100) found.target = 'Enter a whole number from 50 to 100.';
    const next = {
      ...plan,
      me: { birth_year: int('birth_year'), end_age: int('end_age') ?? 0 },
      partner: form.hasPartner
        ? {
            name: form.partner_name.trim(),
            birth_year: int('partner_birth_year'),
            end_age: int('partner_end_age') ?? 0,
            portfolio: money('partner_portfolio'),
            annual_savings: money('partner_savings'),
          }
        : null,
      // The default selection is saved as null so new retirement/brokerage
      // accounts are picked up automatically.
      account_ids: sameSet(form.accountIds, accounts.filter((x) => INVESTED_TYPES.has(x.type)).map((x) => x.id))
        ? null
        : form.accountIds,
      assumptions: {
        stock_pct: stock ?? DEFAULT_ASSUMPTIONS.stock_pct,
        expense_bp: pct('expense', 0, 5, 'fees'),
        projection_real_return_bp: pct('real_return', -5, 15, 'a return'),
        swr_bp: pct('swr', 1, 15, 'a rate'),
      },
      target_success_pct: target ?? 95,
      tax: buildTax(found),
    };
    if (!(next.me.end_age > 0) || next.me.end_age > 120) found.end_age = 'Enter an age up to 120.';
    if (next.partner && (!(next.partner.end_age > 0) || next.partner.end_age > 120)) found.partner_end_age = 'Enter an age up to 120.';
    Object.assign(found, { ...validateSetup(next, currentYear), ...found });
    setErrors(found);
    if (Object.keys(found).length) return;

    setSaving(true);
    setSubmitError('');
    try {
      await onSave(next);
    } catch (err) {
      setSubmitError(err?.message || 'Failed to save your plan.');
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

      <Fieldset legend="You">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField id="ret-birth" label="Birth year" value={form.birth_year} onChange={set('birth_year')} error={errors.birth_year} placeholder="1990" />
          <NumberField id="ret-end" label="Plan until age" value={form.end_age} onChange={set('end_age')} error={errors.end_age} hint="Longer is safer; 95 is common" />
        </div>
      </Fieldset>

      <Fieldset
        legend="Partner"
        aside={(
          <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <input type="checkbox" checked={form.hasPartner} onChange={(e) => set('hasPartner')(e.target.checked)} className="h-4 w-4 rounded border-stone-300 accent-amber-500" />
            Plan for two people
          </label>
        )}
      >
        {form.hasPartner && (
          <>
            <p className="-mt-1 text-xs text-stone-500 dark:text-stone-400">
              Your partner&apos;s accounts aren&apos;t visible here, so enter their invested total and yearly savings.
              The plan runs until the longer-lived of you reaches their age.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="ret-p-name" label="Name">
                <input id="ret-p-name" type="text" value={form.partner_name} onChange={(e) => set('partner_name')(e.target.value)} className={inputClass} />
              </Field>
              <NumberField id="ret-p-birth" label="Birth year" value={form.partner_birth_year} onChange={set('partner_birth_year')} error={errors.partner_birth_year} />
              <NumberField id="ret-p-end" label="Plan until age" value={form.partner_end_age} onChange={set('partner_end_age')} error={errors.partner_end_age} />
              <Field id="ret-p-portfolio" label="Invested today" error={errors.partner_portfolio}>
                <MoneyInput id="ret-p-portfolio" value={form.partner_portfolio} onChange={set('partner_portfolio')} />
              </Field>
              <Field id="ret-p-savings" label="Saves per year" error={errors.partner_savings}>
                <MoneyInput id="ret-p-savings" value={form.partner_savings} onChange={set('partner_savings')} />
              </Field>
            </div>
            {form.taxEnabled && (
              <div>
                <p className="mb-1.5 text-sm font-medium text-stone-700 dark:text-stone-300">Their invested money is mostly</p>
                <TreatmentEditor
                  id="ret-p-treat"
                  label="Partner"
                  value={form.partner_treatment}
                  onChange={set('partner_treatment')}
                  error={errors.partner_treatment}
                />
              </div>
            )}
          </>
        )}
      </Fieldset>

      <Fieldset legend="Accounts in your portfolio">
        {accounts.length === 0 ? (
          <p className="text-sm text-stone-500 dark:text-stone-400">No retirement, brokerage or savings accounts yet. Add them on the Accounts page.</p>
        ) : (
          <ul className="space-y-3">
            {accounts.map((acct) => (
              <li key={acct.id}>
                <label className="flex items-center justify-between gap-3 text-sm text-stone-700 dark:text-stone-300">
                  <span className="flex min-w-0 items-center gap-2">
                    <input type="checkbox" checked={form.accountIds.includes(acct.id)} onChange={() => toggleAccount(acct.id)} className="h-4 w-4 shrink-0 rounded border-stone-300 accent-amber-500" />
                    <span className="truncate">{maskAccountName(acct.name)}</span>
                    <span className="shrink-0 text-xs text-stone-500 dark:text-stone-400">{TYPE_LABELS[acct.type]}</span>
                  </span>
                  <span className="shrink-0 tabular-nums">{formatCurrency(acct.balance, 'USD', { hideCents: true })}</span>
                </label>
                {form.taxEnabled && form.accountIds.includes(acct.id) && (
                  <div className="mt-1.5 pl-6">
                    <TreatmentEditor
                      id={`ret-treat-${acct.id}`}
                      label={maskAccountName(acct.name)}
                      value={form.treatments[acct.id] ?? treatmentText(treatmentFor(plan, acct))}
                      onChange={(v) => setForm((f) => ({ ...f, treatments: { ...f.treatments, [acct.id]: v } }))}
                      error={errors[`treat_${acct.id}`]}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Fieldset>

      <Fieldset
        legend="Taxes"
        aside={(
          <label className="flex items-center gap-2 text-sm text-stone-700 dark:text-stone-300">
            <input type="checkbox" checked={form.taxEnabled} onChange={(e) => set('taxEnabled')(e.target.checked)} className="h-4 w-4 rounded border-stone-300 accent-amber-500" />
            Include income taxes
          </label>
        )}
      >
        {form.taxEnabled && (
          <>
            <p className="-mt-1 text-xs text-stone-500 dark:text-stone-400">
              2026 federal brackets, kept level with inflation. Set each account&apos;s type above, under the account.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="ret-filing" label="Filing status">
                <select id="ret-filing" value={form.filing} onChange={(e) => set('filing')(e.target.value)} className={inputClass}>
                  <option value="auto">{form.hasPartner ? 'Automatic (married filing jointly)' : 'Automatic (single)'}</option>
                  <option value="single">Single</option>
                  <option value="mfj">Married filing jointly</option>
                </select>
              </Field>
              <NumberField id="ret-state" label="State income tax" suffix="%" value={form.state_rate} onChange={set('state_rate')} error={errors.state_rate} hint="Flat rate on income above the standard deduction; 0 for no state tax" />
            </div>
            <div>
              <p className="mb-1.5 text-sm font-medium text-stone-700 dark:text-stone-300">Where your savings go</p>
              <div className="flex flex-wrap gap-4 text-sm text-stone-700 dark:text-stone-300">
                <label className="flex items-center gap-2">
                  <input type="radio" name="ret-mix" checked={form.mixMode === 'auto'} onChange={() => set('mixMode')('auto')} className="accent-amber-500" />
                  Same split as today&apos;s balances
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="ret-mix" checked={form.mixMode === 'custom'} onChange={() => set('mixMode')('custom')} className="accent-amber-500" />
                  Custom split
                </label>
              </div>
              {form.mixMode === 'custom' && (
                <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {MIX_FIELDS.map(({ key, label }) => (
                    <NumberField
                      key={key}
                      id={`ret-mix-${key}`}
                      label={label}
                      suffix="%"
                      value={form.mix[key]}
                      onChange={(v) => setForm((f) => ({ ...f, mix: { ...f.mix, [key]: v } }))}
                    />
                  ))}
                </div>
              )}
              {errors.mix && <p className="mt-1 text-xs text-red-500">{errors.mix}</p>}
            </div>
          </>
        )}
      </Fieldset>

      <Fieldset legend="Assumptions">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField id="ret-stock" label="Stocks in portfolio" suffix="%" value={form.stock_pct} onChange={set('stock_pct')} error={errors.stock_pct} hint="The rest is bonds; rebalanced yearly" />
          <NumberField id="ret-fees" label="Fund fees" suffix="%" value={form.expense} onChange={set('expense')} error={errors.expense} hint="Total yearly expense ratio" />
          <NumberField id="ret-swr" label="Withdrawal rate for FI number" suffix="%" value={form.swr} onChange={set('swr')} error={errors.swr} hint="4% is the classic rule of thumb" />
          <NumberField id="ret-return" label="Simple projection return" suffix="%" value={form.real_return} onChange={set('real_return')} error={errors.real_return} hint="After inflation; used only for the straight-line path" />
          <NumberField id="ret-target" label="Target success rate" suffix="%" value={form.target} onChange={set('target')} error={errors.target} hint="Share of historical cycles that must last" />
        </div>
      </Fieldset>

      <div className="flex justify-end gap-2 pt-1">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save plan'}</Button>
      </div>
    </form>
  );
}
