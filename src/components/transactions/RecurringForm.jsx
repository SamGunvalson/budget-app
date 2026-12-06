import { useState } from 'react';
import AmountInput from '../common/AmountInput';
import { categoryLabel, resolveCategoryId, selectableCategories } from '../../utils/categoryArchive';
import { toCents, toDollars, formatCurrency, CATEGORY_TYPE_ORDER, CATEGORY_TYPE_LABELS, maskAccountName, getTodayString } from '../../utils/helpers';
import { ACCOUNT_TYPES } from '../../services/accounts';
import { FREQUENCY_OPTIONS, DAY_OF_WEEK_LABELS } from '../../utils/recurringCalculations';
import { canPayStatementBalance } from '../../utils/statementPayments';

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`;
}

function getInitialFormValues(initialValues, isEditing) {
  if (!initialValues) {
    return {
      txType: 'expense',
      accountId: '',
      toAccountId: '',
      linkedAccountId: '',
      categoryId: '',
      amount: '',
      description: '',
      payee: '',
      frequency: 'monthly',
      dayOfMonth: '1',
      dayOfMonth2: '15',
      dayOfWeek: '0',
      customInterval: 2,
      customUnit: 'days',
      startDate: isEditing ? '' : getTodayString(),
      endDate: '',
      autoConfirm: true,
      isSplit: false,
      splitMethod: 'equal',
      splitPayer: 'me',
      splitPartnerSharePct: 50,
      toAmountForAccount: '',
      paysStatement: false,
    };
  }

  return {
    txType: initialValues.is_transfer
      ? 'transfer'
      : initialValues.is_income
        ? 'income'
        : 'expense',
    accountId: initialValues.account_id || '',
    toAccountId: initialValues.to_account_id || '',
    linkedAccountId:
      !initialValues.is_transfer && initialValues.to_account_id
        ? initialValues.to_account_id
        : '',
    categoryId: initialValues.category_id || '',
    amount: initialValues.pays_statement_balance && !initialValues.amount
      ? ''
      : String(toDollars(Math.abs(initialValues.amount), { raw: true })),
    description: initialValues.description || '',
    payee: initialValues.payee || '',
    frequency: initialValues.frequency || 'monthly',
    dayOfMonth: String(initialValues.day_of_month || 1),
    dayOfMonth2: String(initialValues.day_of_month_2 || 15),
    dayOfWeek: String(initialValues.day_of_week ?? 0),
    customInterval: initialValues.custom_interval || 2,
    customUnit: initialValues.custom_unit || 'months',
    startDate: initialValues.start_date || '',
    endDate: initialValues.end_date || '',
    autoConfirm: initialValues.auto_confirm ?? true,
    isSplit: initialValues.is_split || false,
    splitMethod: initialValues.split_method || 'equal',
    splitPayer: initialValues.split_payer || 'me',
    splitPartnerSharePct: initialValues.split_partner_share_pct ?? 50,
    toAmountForAccount:
      initialValues.to_amount != null
        ? String(toDollars(Math.abs(initialValues.to_amount), { raw: true }))
        : '',
    paysStatement: !!initialValues.pays_statement_balance,
  };
}

/**
 * RecurringForm — create or edit a recurring transaction template.
 * Supports expense, income, and transfer types, plus semi-monthly frequency.
 *
 * Props:
 *  - categories: Array of category objects
 *  - accounts: Array of account objects
 *  - initialValues: optional template object when editing
 *  - onSubmit(values): called with template fields (amount already in cents)
 *  - onCancel(): close form
 *  - isEditing: boolean flag
 */
export default function RecurringForm({
  categories: allCategories = [],
  accounts = [],
  initialValues,
  onSubmit,
  onCancel,
  isEditing = false,
  partnership = null,
  partnerEmail = '',
}) {
  const categories = selectableCategories(allCategories, isEditing ? [initialValues?.category_id] : []);
  const [initialFormValues] = useState(() =>
    getInitialFormValues(initialValues, isEditing),
  );
  // 'expense' | 'income' | 'transfer'
  const [txType, setTxType] = useState(initialFormValues.txType);
  const [accountId, setAccountId] = useState(initialFormValues.accountId);
  const [toAccountId, setToAccountId] = useState(initialFormValues.toAccountId);
  const [linkedAccountId, setLinkedAccountId] = useState(initialFormValues.linkedAccountId);
  const [categoryId, setCategoryId] = useState(initialFormValues.categoryId);
  const [amount, setAmount] = useState(initialFormValues.amount);
  const [description, setDescription] = useState(initialFormValues.description);
  const [payee, setPayee] = useState(initialFormValues.payee);
  const [frequency, setFrequency] = useState(initialFormValues.frequency);
  const [dayOfMonth, setDayOfMonth] = useState(initialFormValues.dayOfMonth);
  const [dayOfMonth2, setDayOfMonth2] = useState(initialFormValues.dayOfMonth2);
  const [dayOfWeek, setDayOfWeek] = useState(initialFormValues.dayOfWeek);
  const [customInterval, setCustomInterval] = useState(initialFormValues.customInterval);
  const [customUnit, setCustomUnit] = useState(initialFormValues.customUnit);
  const [startDate, setStartDate] = useState(initialFormValues.startDate);
  const [endDate, setEndDate] = useState(initialFormValues.endDate);
  const [autoConfirm, setAutoConfirm] = useState(initialFormValues.autoConfirm);
  // Split expense configuration
  const [isSplit, setIsSplit] = useState(initialFormValues.isSplit);
  const [splitMethod, setSplitMethod] = useState(initialFormValues.splitMethod);
  const [splitPayer, setSplitPayer] = useState(initialFormValues.splitPayer);
  const [splitPartnerSharePct, setSplitPartnerSharePct] = useState(initialFormValues.splitPartnerSharePct);
  // Asymmetric transfer: amount credited to destination account (null/blank = symmetric)
  const [toAmountForAccount, setToAmountForAccount] = useState(initialFormValues.toAmountForAccount);
  // Credit card payment that pays the card's statement balance
  const [paysStatement, setPaysStatement] = useState(initialFormValues.paysStatement);
  const [errors, setErrors] = useState({});
  const [isSaving, setIsSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(!isEditing);

  // Derive isIncome and isTransfer from txType
  const isIncome = txType === 'income';
  const isTransfer = txType === 'transfer';

  // Statement payments: a transfer into a credit card can take its amount and
  // due date from the card's statement cycle instead of a fixed schedule.
  const toAccount = isTransfer ? accounts.find((a) => a.id === toAccountId) : null;
  const toCard = toAccount?.type === 'credit_card' ? toAccount : null;
  const cardReady = canPayStatementBalance(toCard);
  const statementMode = !!toCard && cardReady && paysStatement;

  // Filter categories based on type
  const filteredCategories = isTransfer
    ? categories.filter((c) => c.type === 'transfer')
    : categories.filter((c) => c.type !== 'transfer');
  const effectiveCategoryId = resolveCategoryId(filteredCategories, categoryId);

  // Group filtered categories by type
  const groupedCategories = CATEGORY_TYPE_ORDER
    .map((type) => ({
      type,
      label: CATEGORY_TYPE_LABELS[type],
      items: filteredCategories.filter((c) => c.type === type),
    }))
    .filter((g) => g.items.length > 0);

  // Group accounts by type — exclude closed accounts unless already selected (editing)
  const openAccounts = accounts.filter((a) => !a.closed_at || a.id === accountId || a.id === toAccountId || a.id === linkedAccountId);
  const groupedAccounts = Object.entries(
    openAccounts.reduce((acc, a) => {
      const label = (ACCOUNT_TYPES[a.type]?.label || a.type) + (a.closed_at ? ' (Closed)' : '');
      if (!acc[label]) acc[label] = [];
      acc[label].push(a);
      return acc;
    }, {}),
  );

  // Whether we need day_of_month, day_of_month_2, or day_of_week
  const needsDayOfMonth = !statementMode && (['monthly', 'semi_monthly', 'quarterly', 'yearly'].includes(frequency)
    || (frequency === 'custom' && customUnit === 'months'));
  const needsDayOfMonth2 = !statementMode && frequency === 'semi_monthly';
  const needsDayOfWeek = !statementMode && ['weekly', 'biweekly'].includes(frequency);

  const validate = () => {
    const errs = {};
    if (!accountId) errs.accountId = 'Account is required';
    if (isTransfer && !toAccountId) errs.toAccountId = 'Destination account is required';
    if (isTransfer && toAccountId === accountId) errs.toAccountId = 'From and To accounts must be different';
    if (!isTransfer && linkedAccountId && linkedAccountId === accountId) errs.linkedAccountId = 'Linked account must be different from the main account';
    if (!effectiveCategoryId) errs.categoryId = 'Category is required';
    if (!description.trim()) errs.description = 'Description is required';
    const amtNum = parseFloat(amount);
    if (!statementMode && (!amount || isNaN(amtNum) || amtNum <= 0)) errs.amount = 'Enter a positive amount';
    // Asymmetric transfer validation (applies to both pure transfers and linked transfers)
    if (!statementMode && (isTransfer || linkedAccountId) && toAmountForAccount !== '') {
      const toAmt = parseFloat(toAmountForAccount);
      if (isNaN(toAmt) || toAmt <= 0) errs.toAmountForAccount = 'Enter a positive amount';
      else if (!isNaN(amtNum) && toAmt > amtNum) errs.toAmountForAccount = 'Cannot exceed the total payment amount';
    }
    if (!startDate) errs.startDate = 'Start date is required';
    if (endDate && endDate < startDate) errs.endDate = 'End date must be after start date';
    if (!isTransfer && isSplit && splitMethod === 'custom') {
      const pct = parseInt(splitPartnerSharePct, 10);
      if (isNaN(pct) || pct < 1 || pct > 99) errs.splitPartnerSharePct = 'Partner share must be 1–99%';
    }
    if (!statementMode && frequency === 'custom') {
      const iv = parseInt(customInterval, 10);
      if (isNaN(iv) || iv < 1) errs.customInterval = 'Interval must be at least 1';
    }
    if (needsDayOfMonth) {
      const d = parseInt(dayOfMonth, 10);
      if (isNaN(d) || d < 1 || d > 31) errs.dayOfMonth = 'Day must be 1–31';
    }
    if (needsDayOfMonth2) {
      const d2 = parseInt(dayOfMonth2, 10);
      if (isNaN(d2) || d2 < 1 || d2 > 31) errs.dayOfMonth2 = 'Second day must be 1–31';
      if (!errs.dayOfMonth && !errs.dayOfMonth2 && parseInt(dayOfMonth, 10) === d2) {
        errs.dayOfMonth2 = 'Days must be different';
      }
    }
    setErrors(errs);
    const hasScheduleErrors = ['startDate', 'endDate', 'dayOfMonth', 'dayOfMonth2', 'customInterval'].some((k) => errs[k]);
    if (hasScheduleErrors) setScheduleOpen(true);
    return Object.keys(errs).length === 0;
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!validate()) return;

    setIsSaving(true);
    setSubmitError('');

    // Statement payments store no amount; the card's statement supplies it.
    const amountCents = statementMode ? 0 : toCents(parseFloat(amount));

    try {
      await onSubmit({
        account_id: accountId,
        category_id: effectiveCategoryId,
        description: description.trim(),
        payee: payee.trim() || null,
        amount: Math.abs(amountCents),
        is_income: isIncome,
        is_transfer: isTransfer,
        to_account_id: isTransfer ? toAccountId : (linkedAccountId || null),
        frequency: statementMode ? 'monthly' : frequency,
        day_of_month: statementMode
          ? toCard.payment_due_day
          : needsDayOfMonth ? parseInt(dayOfMonth, 10) : null,
        day_of_month_2: needsDayOfMonth2 ? parseInt(dayOfMonth2, 10) : null,
        day_of_week: needsDayOfWeek ? parseInt(dayOfWeek, 10) : null,
        custom_interval: !statementMode && frequency === 'custom' ? parseInt(customInterval, 10) : null,
        custom_unit: !statementMode && frequency === 'custom' ? customUnit : null,
        start_date: startDate,
        end_date: endDate || null,
        auto_confirm: autoConfirm,
        is_split: isTransfer ? false : isSplit,
        split_method: !isTransfer && isSplit ? splitMethod : null,
        split_payer: !isTransfer && isSplit ? splitPayer : null,
        split_partner_share_pct:
          !isTransfer && isSplit && splitMethod === 'custom'
            ? parseInt(splitPartnerSharePct, 10)
            : null,
        to_amount: !statementMode && (isTransfer || linkedAccountId) && toAmountForAccount !== ''
          ? Math.abs(toCents(parseFloat(toAmountForAccount)))
          : null,
        pays_statement_balance: statementMode,
      });
    } catch (err) {
      setSubmitError(err?.message || 'Failed to save recurring template');
    } finally {
      setIsSaving(false);
    }
  };

  const inputClass =
    'w-full rounded-xl border border-stone-200 bg-white px-4 py-1.5 sm:py-2.5 text-sm text-stone-900 shadow-sm transition-all focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100';
  const labelClass = 'mb-1 sm:mb-1.5 block text-sm font-medium text-stone-700 dark:text-stone-300';
  const errorClass = 'mt-1 text-xs text-red-500';

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      {submitError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
          {submitError}
        </div>
      )}

      {/* Expense / Income / Transfer toggle */}
      <div>
        <label className={labelClass}>Type</label>
        <div className="inline-flex rounded-xl border border-stone-200/60 bg-white p-1 shadow-sm dark:border-stone-700 dark:bg-stone-800">
          <button
            type="button"
            onClick={() => setTxType('expense')}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-all ${
              txType === 'expense'
                ? 'bg-amber-500 text-stone-950 shadow-md shadow-amber-200/50 dark:shadow-none'
                : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
            }`}
          >
            Expense
          </button>
          <button
            type="button"
            onClick={() => setTxType('income')}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-all ${
              txType === 'income'
                ? 'bg-emerald-500 text-white shadow-md shadow-emerald-200/50 dark:shadow-none'
                : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
            }`}
          >
            Income
          </button>
          <button
            type="button"
            onClick={() => setTxType('transfer')}
            className={`rounded-lg px-4 py-1.5 text-sm font-medium transition-all ${
              txType === 'transfer'
                ? 'bg-blue-500 text-white shadow-md shadow-blue-200/50'
                : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
            }`}
          >
            Transfer
          </button>
        </div>
      </div>

      {/* Description + Payee */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>Description *</label>
          <input
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={isTransfer ? 'e.g., Credit Card Payment, Savings Transfer' : 'e.g., Rent, Netflix, Salary'}
            className={inputClass}
          />
          {errors.description && <p className={errorClass}>{errors.description}</p>}
        </div>
        <div>
          <label className={labelClass}>Payee</label>
          <input
            type="text"
            value={payee}
            onChange={(e) => setPayee(e.target.value)}
            placeholder="e.g., Landlord"
            className={inputClass}
          />
        </div>
      </div>

      {/* Amount + Category */}
      <div className="grid grid-cols-2 gap-3">
        {statementMode ? (
          <div>
            <label className={labelClass}>Total payment</label>
            <p className="rounded-xl border border-dashed border-stone-200 px-4 py-1.5 text-sm text-stone-500 sm:py-2.5 dark:border-stone-700 dark:text-stone-400">
              Statement balance
            </p>
          </div>
        ) : (
        <div>
          <label className={labelClass}>{isTransfer ? 'Total payment ($) *' : 'Amount ($) *'}</label>
          <AmountInput
            type="number"
            step="0.01"
            min="0.01"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            onAmountChange={setAmount}
            calculatorLabel="Recurring amount"
            disabled={isSaving}
            placeholder="0.00"
            className={inputClass}
          />
          {errors.amount && <p className={errorClass}>{errors.amount}</p>}
        </div>
        )}
        <div>
          <label className={labelClass}>Category *</label>
          <select value={effectiveCategoryId} onChange={(e) => setCategoryId(e.target.value)} className={inputClass}>
            <option value="">{filteredCategories.length ? 'Select…' : 'No available categories — create or restore one'}</option>
            {groupedCategories.map((g) => (
              <optgroup key={g.type} label={g.label}>
                {g.items.map((c) => (
                  <option key={c.id} value={c.id}>{categoryLabel(c)}</option>
                ))}
              </optgroup>
            ))}
          </select>
          {errors.categoryId && <p className={errorClass}>{errors.categoryId}</p>}
        </div>
      </div>

      {/* Asymmetric transfer amount (e.g. only principal credited to loan account) */}
      {!statementMode && (isTransfer ? toAccountId : linkedAccountId) && (
        <div>
          <label className={labelClass}>
            {isTransfer ? 'Amount applied to account ($)' : 'Amount applied to linked account ($)'}
            <span className="ml-1 text-xs font-normal text-stone-400 dark:text-stone-400">optional</span>
          </label>
          <AmountInput
            type="number"
            step="0.01"
            min="0.01"
            value={toAmountForAccount}
            onChange={(e) => setToAmountForAccount(e.target.value)}
            onAmountChange={setToAmountForAccount}
            calculatorLabel="Recurring amount applied to account"
            disabled={isSaving}
            placeholder="Leave blank for full amount"
            className={inputClass}
          />
          {errors.toAmountForAccount
            ? <p className={errorClass}>{errors.toAmountForAccount}</p>
            : toAmountForAccount !== '' && !isNaN(parseFloat(toAmountForAccount)) && parseFloat(toAmountForAccount) < parseFloat(amount) && (
              <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
                {formatCurrency(toCents(parseFloat(amount)) - toCents(parseFloat(toAmountForAccount)))} will not be credited to any account (e.g. interest)
              </p>
            )
          }
        </div>
      )}

      {/* Account(s) */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{isTransfer ? 'From *' : 'Account *'}</label>
          <select value={accountId} onChange={(e) => setAccountId(e.target.value)} className={inputClass}>
            <option value="">Account…</option>
            {groupedAccounts.map(([group, accts]) => (
              <optgroup key={group} label={group}>
                {accts.map((a) => (
                  <option key={a.id} value={a.id}>{maskAccountName(a.name)}</option>
                ))}
              </optgroup>
            ))}
          </select>
          {errors.accountId && <p className={errorClass}>{errors.accountId}</p>}
        </div>
        <div>
          {isTransfer ? (
            <>
              <label className={labelClass}>To *</label>
              <select value={toAccountId} onChange={(e) => setToAccountId(e.target.value)} className={inputClass}>
                <option value="">Account…</option>
                {groupedAccounts.map(([group, accts]) => (
                  <optgroup key={group} label={group}>
                    {accts.map((a) => (
                      <option key={a.id} value={a.id}>{maskAccountName(a.name)}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {errors.toAccountId && <p className={errorClass}>{errors.toAccountId}</p>}
            </>
          ) : (
            <>
              <label className={labelClass}>
                Linked
                <span className="group relative ml-1 inline-flex cursor-default">
                  <svg className="h-3.5 w-3.5 text-stone-400 dark:text-stone-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
                  </svg>
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 w-56 -translate-x-1/2 rounded-lg bg-stone-800 px-3 py-2 text-xs font-normal text-stone-100 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 dark:bg-stone-700">
                    Creates a neutral companion on the linked account — won't affect budget totals.
                  </span>
                </span>
              </label>
              <select value={linkedAccountId} onChange={(e) => setLinkedAccountId(e.target.value)} className={inputClass}>
                <option value="">None</option>
                {groupedAccounts.map(([group, accts]) => (
                  <optgroup key={group} label={group}>
                    {accts.filter((a) => a.id !== accountId).map((a) => (
                      <option key={a.id} value={a.id}>{maskAccountName(a.name)}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              {errors.linkedAccountId && <p className={errorClass}>{errors.linkedAccountId}</p>}
            </>
          )}
        </div>
      </div>

      {/* Pay the card's statement balance */}
      {toCard && (
        <div className="flex items-start gap-3 rounded-xl border border-stone-200/60 bg-stone-50/50 px-4 py-3 dark:border-stone-700 dark:bg-stone-800/50">
          <label className={`relative mt-0.5 inline-flex items-center ${cardReady ? 'cursor-pointer' : 'cursor-not-allowed opacity-50'}`}>
            <input
              type="checkbox"
              checked={statementMode}
              disabled={!cardReady || isSaving}
              onChange={(e) => setPaysStatement(e.target.checked)}
              aria-label="Pay statement balance"
              className="peer sr-only"
            />
            <div className="peer h-5 w-9 rounded-full bg-stone-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-amber-500 peer-checked:after:translate-x-full peer-focus:ring-2 peer-focus:ring-amber-500 dark:bg-stone-600 dark:peer-checked:bg-amber-500" />
          </label>
          <div className="min-w-0">
            <p className="text-sm font-medium text-stone-700 dark:text-stone-300">Pay statement balance</p>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              {cardReady
                ? <>Pays each statement in full on the {ordinal(toCard.payment_due_day)}, after it closes on the {ordinal(toCard.statement_close_day)}. Months with no balance are skipped; you can still edit any payment.</>
                : <>Add this card&apos;s statement close day and payment due day on the Accounts page to use this.</>}
            </p>
          </div>
        </div>
      )}

      {/* Schedule section (collapsible) */}
      <div className="rounded-xl border border-stone-200/60 bg-stone-50/50 p-4 dark:border-stone-700 dark:bg-stone-800/50">
        <button
          type="button"
          onClick={() => setScheduleOpen((v) => !v)}
          className="flex w-full items-center justify-between rounded-lg text-left"
        >
          <span className="text-sm font-semibold text-stone-800 dark:text-stone-200">Schedule</span>
          <span className="flex items-center gap-2">
            {!scheduleOpen && (
              <span className="text-xs font-normal text-amber-600 dark:text-amber-400">
                {statementMode
                  ? `Monthly · Due the ${ordinal(toCard.payment_due_day)}`
                  : FREQUENCY_OPTIONS.find((o) => o.value === frequency)?.label}
                {needsDayOfMonth && ` · Day ${dayOfMonth}`}
                {needsDayOfWeek && ` · ${DAY_OF_WEEK_LABELS[parseInt(dayOfWeek, 10)]}`}
              </span>
            )}
            <svg
              className={`h-4 w-4 shrink-0 text-stone-400 transition-transform dark:text-stone-400 ${scheduleOpen ? 'rotate-180' : ''}`}
              fill="none"
              viewBox="0 0 24 24"
              strokeWidth={2}
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" />
            </svg>
          </span>
        </button>

        {scheduleOpen && (<>
          {statementMode && (
            <p className="mt-4 text-sm text-stone-600 dark:text-stone-400">
              Monthly on the card&apos;s due date (the {ordinal(toCard.payment_due_day)}). Change it on the Accounts page.
            </p>
          )}
          {/* Frequency + Day selectors */}
          {!statementMode && (
          <div className="mt-4 grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Frequency *</label>
              <select value={frequency} onChange={(e) => setFrequency(e.target.value)} className={inputClass}>
                {FREQUENCY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {/* Custom interval inputs — tucked under the frequency selector */}
              {frequency === 'custom' && (
                <div className="mt-2">
                  <label className={labelClass}>Repeat Every *</label>
                  <div className="flex gap-2">
                    <input
                      type="number"
                      min="1"
                      max="365"
                      value={customInterval}
                      onChange={(e) => setCustomInterval(e.target.value)}
                      className="w-16 shrink-0 rounded-xl border border-stone-200 bg-white px-3 py-1.5 sm:py-2.5 text-sm text-stone-900 shadow-sm transition-all focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                    />
                    <select
                      value={customUnit}
                      onChange={(e) => setCustomUnit(e.target.value)}
                      className="flex-1 min-w-0 rounded-xl border border-stone-200 bg-white px-3 py-1.5 sm:py-2.5 text-sm text-stone-900 shadow-sm transition-all focus:border-amber-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100"
                    >
                      <option value="days">Days</option>
                      <option value="weeks">Weeks</option>
                      <option value="months">Months</option>
                    </select>
                  </div>
                  {errors.customInterval && <p className={errorClass}>{errors.customInterval}</p>}
                </div>
              )}
            </div>

            {needsDayOfMonth && (
              <div>
                <label className={labelClass}>{needsDayOfMonth2 ? 'First Day *' : 'Day of Month *'}</label>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={dayOfMonth}
                  onChange={(e) => setDayOfMonth(e.target.value)}
                  className={inputClass}
                />
                {errors.dayOfMonth && <p className={errorClass}>{errors.dayOfMonth}</p>}
              </div>
            )}

            {needsDayOfMonth2 && (
              <div>
                <label className={labelClass}>Second Day *</label>
                <input
                  type="number"
                  min="1"
                  max="31"
                  value={dayOfMonth2}
                  onChange={(e) => setDayOfMonth2(e.target.value)}
                  className={inputClass}
                />
                {errors.dayOfMonth2 && <p className={errorClass}>{errors.dayOfMonth2}</p>}
              </div>
            )}

            {needsDayOfWeek && (
              <div>
                <label className={labelClass}>Day of Week *</label>
                <select value={dayOfWeek} onChange={(e) => setDayOfWeek(e.target.value)} className={inputClass}>
                  {DAY_OF_WEEK_LABELS.map((label, i) => (
                    <option key={i} value={i}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          )}

          {/* Start / End dates */}
          <div className="mt-3 grid grid-cols-2 gap-3">
            <div>
              <label className={labelClass}>Start Date *</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className={inputClass}
              />
              {errors.startDate && <p className={errorClass}>{errors.startDate}</p>}
            </div>
            <div>
              <label className={labelClass}>End Date (optional)</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className={inputClass}
              />
              {errors.endDate && <p className={errorClass}>{errors.endDate}</p>}
            </div>
          </div>

          {/* Auto-confirm toggle */}
          <div className="mt-3 flex items-center gap-3 rounded-xl border border-stone-200 bg-stone-50/30 px-4 py-3 dark:border-stone-700 dark:bg-stone-700/20">
            <label className="relative inline-flex cursor-pointer items-center">
              <input
                type="checkbox"
                checked={autoConfirm}
                onChange={(e) => setAutoConfirm(e.target.checked)}
                className="peer sr-only"
              />
              <div className="peer h-5 w-9 rounded-full bg-stone-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-emerald-500 peer-checked:after:translate-x-full peer-focus:ring-2 peer-focus:ring-emerald-500 dark:bg-stone-600 dark:peer-checked:bg-emerald-500" />
            </label>
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-medium text-stone-700 dark:text-stone-300">Auto-post on due date</span>
              <span className="group relative inline-flex cursor-default">
                <svg className="h-3.5 w-3.5 text-stone-400 dark:text-stone-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
                </svg>
                <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 w-56 -translate-x-1/2 rounded-lg bg-stone-800 px-3 py-2 text-xs font-normal text-stone-100 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 dark:bg-stone-700">
                  Disable for variable amounts that need review before posting.
                </span>
              </span>
            </div>
          </div>
        </>)}
      </div>

      {/* Split expense configuration — hidden for transfers */}
      {!isTransfer && (
        <div className="rounded-xl border border-stone-200/60 bg-stone-50/50 p-4 dark:border-stone-700 dark:bg-stone-800/50">
          <p className="mb-3 text-sm font-semibold text-stone-800 dark:text-stone-200">Split Expense</p>

          {!partnership ? (
            /* No partnership — show disabled toggle with tooltip */
            <div className="flex items-center gap-3 opacity-50">
              <label className="relative inline-flex cursor-not-allowed items-center">
                <input type="checkbox" disabled className="peer sr-only" />
                <div className="peer h-5 w-9 rounded-full bg-stone-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] dark:bg-stone-600" />
              </label>
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-stone-700 dark:text-stone-300">Split with partner</span>
                <span className="group relative inline-flex cursor-default">
                  <svg className="h-3.5 w-3.5 text-stone-400 dark:text-stone-400" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M11.25 11.25l.041-.02a.75.75 0 011.063.852l-.708 2.836a.75.75 0 001.063.853l.041-.021M21 12a9 9 0 11-18 0 9 9 0 0118 0zm-9-3.75h.008v.008H12V8.25z" />
                  </svg>
                  <span className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1.5 w-56 -translate-x-1/2 rounded-lg bg-stone-800 px-3 py-2 text-xs font-normal text-stone-100 opacity-0 shadow-lg transition-opacity group-hover:opacity-100 dark:bg-stone-700">
                    Set up a partner in Split Expenses to use this feature.
                  </span>
                </span>
              </div>
            </div>
          ) : (
            <>
              {/* Split toggle */}
              <div className="flex items-center gap-3">
                <label className="relative inline-flex cursor-pointer items-center">
                  <input
                    type="checkbox"
                    checked={isSplit}
                    onChange={(e) => setIsSplit(e.target.checked)}
                    className="peer sr-only"
                  />
                  <div className="peer h-5 w-9 rounded-full bg-stone-300 after:absolute after:left-[2px] after:top-[2px] after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-all after:content-[''] peer-checked:bg-pink-500 peer-checked:after:translate-x-full peer-focus:ring-2 peer-focus:ring-pink-500 dark:bg-stone-600 dark:peer-checked:bg-pink-500" />
                </label>
                <span className="text-sm font-medium text-stone-700 dark:text-stone-300">
                  Split with {partnerEmail || 'partner'}
                </span>
              </div>

              {/* Split configuration — visible when isSplit */}
              {isSplit && (
                <div className="mt-3 space-y-3">
                  {/* Who pays */}
                  <div>
                    <label className={labelClass}>Who pays?</label>
                    <div className="inline-flex rounded-xl border border-stone-200/60 bg-white p-1 shadow-sm dark:border-stone-700 dark:bg-stone-800">
                      <button
                        type="button"
                        onClick={() => setSplitPayer('me')}
                        className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-all ${
                          splitPayer === 'me'
                            ? 'bg-pink-500 text-white shadow-md shadow-pink-200/50'
                            : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
                        }`}
                      >
                        I pay
                      </button>
                      <button
                        type="button"
                        onClick={() => setSplitPayer('partner')}
                        className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-all ${
                          splitPayer === 'partner'
                            ? 'bg-pink-500 text-white shadow-md shadow-pink-200/50'
                            : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
                        }`}
                      >
                        {partnerEmail || 'Partner'} pays
                      </button>
                    </div>
                  </div>

                  {/* Split method */}
                  <div>
                    <label className={labelClass}>Split</label>
                    <div className="inline-flex rounded-xl border border-stone-200/60 bg-white p-1 shadow-sm dark:border-stone-700 dark:bg-stone-800">
                      <button
                        type="button"
                        onClick={() => setSplitMethod('equal')}
                        className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-all ${
                          splitMethod === 'equal'
                            ? 'bg-pink-500 text-white shadow-md shadow-pink-200/50'
                            : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
                        }`}
                      >
                        Equal (50/50)
                      </button>
                      <button
                        type="button"
                        onClick={() => setSplitMethod('full')}
                        className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-all ${
                          splitMethod === 'full'
                            ? 'bg-pink-500 text-white shadow-md shadow-pink-200/50'
                            : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
                        }`}
                      >
                        Full (100%)
                      </button>
                      <button
                        type="button"
                        onClick={() => setSplitMethod('custom')}
                        className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-all ${
                          splitMethod === 'custom'
                            ? 'bg-pink-500 text-white shadow-md shadow-pink-200/50'
                            : 'text-stone-600 hover:bg-stone-50 dark:text-stone-400 dark:hover:bg-stone-700'
                        }`}
                      >
                        Custom
                      </button>
                    </div>
                  </div>

                  {/* Custom share % */}
                  {splitMethod === 'custom' && (
                    <div className="max-w-[12rem]">
                      <label className={labelClass}>Partner's share (%)</label>
                      <input
                        type="number"
                        min="1"
                        max="99"
                        value={splitPartnerSharePct}
                        onChange={(e) => setSplitPartnerSharePct(e.target.value)}
                        className={inputClass}
                      />
                      {errors.splitPartnerSharePct && (
                        <p className={errorClass}>{errors.splitPartnerSharePct}</p>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Actions */}
      <div className="flex justify-end gap-3 pt-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded-xl border border-stone-200 bg-white px-5 py-2.5 text-sm font-medium text-stone-600 shadow-sm transition-all hover:bg-stone-50 hover:shadow-md focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSaving}
          className="rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-semibold text-stone-950 shadow-md transition-all hover:bg-amber-600 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-2 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isSaving ? 'Saving…' : isEditing ? 'Update Template' : 'Create Template'}
        </button>
      </div>
    </form>
  );
}
