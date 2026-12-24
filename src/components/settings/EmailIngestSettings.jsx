import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import useAuth from '../../hooks/useAuth';
import {
  useAccounts,
  useAlertCardMappings,
  useBillLinks,
  useCategories,
  useEmailIngestActivity,
  useEmailIngestSettings,
  useRecurringTemplates,
  useUnlinkedBills,
} from '../../hooks/queries';
import {
  ALERT_ISSUERS,
  billableTemplates,
  createAlertCardMapping,
  deleteAlertCardMapping,
  deleteBillLink,
  dismissUnlinkedBill,
  isEmailIngestUnavailable,
  issuerLabel,
  linkBill,
  retryEmailAlerts,
  saveEmailIngestSettings,
} from '../../services/emailIngest';
import { isAvailableCategory } from '../../utils/categoryArchive';
import { buttonClasses } from '../../utils/buttonClasses';
import { inputClass, labelClass } from '../../utils/formClasses';
import { formatCurrency, formatDate, maskAccountName, maskCardLast4, toDateString } from '../../utils/helpers';

const SPENDING_TYPES = new Set(['needs', 'wants', 'savings']);

const STATUS_LABELS = {
  imported: { label: 'Imported', tone: 'text-emerald-700 dark:text-emerald-400' },
  unmapped_card: { label: 'Card not mapped', tone: 'text-orange-600 dark:text-orange-400' },
  account_unavailable: { label: 'Account closed', tone: 'text-orange-600 dark:text-orange-400' },
  unmapped_bill: { label: 'Bill not linked', tone: 'text-orange-600 dark:text-orange-400' },
  no_recurring_match: { label: 'Waiting', tone: 'text-orange-600 dark:text-orange-400' },
  rejected: { label: 'Rejected', tone: 'text-red-600 dark:text-red-400' },
  skipped: { label: 'Skipped', tone: 'text-stone-500 dark:text-stone-400' },
  failed: { label: 'Failed', tone: 'text-red-600 dark:text-red-400' },
};

const REASON_LABELS = {
  unsupported_sender: 'Not from a supported bank or biller',
  unrecognized_alert: 'Not a purchase alert or bill',
  sender_not_authenticated: 'Sender could not be verified',
  message_too_large: 'Email too large',
  parse_error: 'Could not read the email',
  invalid_alert: 'Alert details were invalid',
};

function Switch({ checked, onChange, disabled, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 disabled:opacity-50 ${
        checked ? 'bg-emerald-500' : 'bg-stone-300 dark:bg-stone-600'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

/**
 * Settings → Email import: turn ingest on, choose the fallback category, map
 * alert cards to accounts, link bills to recurring transactions, and see recent ingest activity.
 */
export default function EmailIngestSettings() {
  const queryClient = useQueryClient();
  const { session } = useAuth();
  const userId = session?.user?.id ?? '';
  const settingsQuery = useEmailIngestSettings();
  const mappingsQuery = useAlertCardMappings();
  const activityQuery = useEmailIngestActivity();
  const billLinksQuery = useBillLinks();
  const unlinkedBillsQuery = useUnlinkedBills();
  const templatesData = useRecurringTemplates().data;
  const accountsData = useAccounts().data;
  const categoriesData = useCategories().data;
  const accounts = useMemo(() => accountsData ?? [], [accountsData]);
  const categories = useMemo(() => categoriesData ?? [], [categoriesData]);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState({ issuer: ALERT_ISSUERS[0].value, card_last4: '', account_id: '' });
  // Recurring transaction chosen for each unlinked bill, by issuer, account and biller.
  const [billChoice, setBillChoice] = useState({});
  const [copied, setCopied] = useState(false);

  const settings = settingsQuery.data ?? null;
  const enabled = !!settings?.enabled;
  const mappings = mappingsQuery.data ?? [];
  const billLinks = billLinksQuery.data ?? [];
  const unlinkedBills = unlinkedBillsQuery.data ?? [];
  const activity = activityQuery.data ?? { recent: [], waitingCount: 0 };

  const openAccounts = useMemo(
    () => accounts
      .filter((a) => a.is_active !== false && !a.closed_at)
      .sort((a, b) => (a.type === 'credit_card' ? 0 : 1) - (b.type === 'credit_card' ? 0 : 1) || a.name.localeCompare(b.name)),
    [accounts],
  );
  const accountName = (id) => {
    const account = accounts.find((a) => a.id === id);
    return account ? maskAccountName(account.name) : 'Unknown account';
  };
  const fallbackOptions = useMemo(
    () => categories.filter((c) => isAvailableCategory(c) && SPENDING_TYPES.has(c.type))
      .sort((a, b) => a.name.localeCompare(b.name)),
    [categories],
  );

  const templates = useMemo(() => billableTemplates(templatesData), [templatesData]);
  const templateName = (id) => templates.find((t) => t.id === id)?.description ?? 'Unavailable recurring transaction';
  const linkedTemplateIds = new Set(billLinks.map((l) => l.recurring_template_id));
  const linkableTemplates = templates.filter((t) => !linkedTemplateIds.has(t.id));

  const queries = [settingsQuery, mappingsQuery, billLinksQuery, unlinkedBillsQuery, activityQuery];
  const unavailable = queries
    .some((q) => isEmailIngestUnavailable(q.error));
  const loadError = !unavailable
    && queries.find((q) => q.error)?.error.message;

  const run = async (action, { success, alsoTransactions = false } = {}) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await action();
      await queryClient.invalidateQueries({ queryKey: ['email_ingest'] });
      if (alsoTransactions) await queryClient.invalidateQueries({ queryKey: ['transactions'] });
      if (success) setNotice(typeof success === 'function' ? success(result) : success);
      return true;
    } catch (err) {
      setError(err?.message || 'Something went wrong. Nothing was changed.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const last4Valid = /^\d{4}$/.test(draft.card_last4);
  const handleAddMapping = async (e) => {
    e.preventDefault();
    if (!last4Valid || !draft.account_id) return;
    const ok = await run(() => createAlertCardMapping(draft), { success: 'Card mapped.' });
    if (ok) setDraft((d) => ({ ...d, card_last4: '' }));
  };

  const copyUserId = async () => {
    try {
      await navigator.clipboard.writeText(userId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
    }
  };

  return (
    <section className="animate-fade-in-up rounded-2xl border border-stone-200/60 bg-white p-6 shadow-md shadow-stone-200/30 dark:border-stone-700 dark:bg-stone-800 dark:shadow-none">
      <div className="mb-1 flex items-start justify-between gap-4">
        <h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100">Email import</h2>
        {!unavailable && settingsQuery.isSuccess && (
          <Switch
            checked={enabled}
            disabled={busy}
            label="Import card alerts and bills from email"
            onChange={(next) => run(() => saveEmailIngestSettings({ enabled: next }), {
              success: next ? 'Email import is on.' : 'Email import is off.',
            })}
          />
        )}
      </div>
      <p className="mb-5 text-sm text-stone-500 dark:text-stone-400">
        Card purchase alerts from your Gmail become transactions marked for review. Utility bills
        update the amount and date of their recurring transaction.
      </p>

      {unavailable ? (
        <p className="rounded-xl bg-stone-50 px-4 py-3 text-sm text-stone-600 dark:bg-stone-900/60 dark:text-stone-300">
          Email import isn&apos;t set up on this server yet. The server&apos;s owner needs to apply the
          email ingest database upgrade and run the ingest service (see <code>server/ingest/README.md</code>).
        </p>
      ) : loadError ? (
        <p className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
          Couldn&apos;t load email import settings. {loadError}
        </p>
      ) : (
        <div className="space-y-6">
          {/* Fallback category */}
          <div>
            <label htmlFor="ingest-fallback" className={labelClass}>Category when nothing matches</label>
            <select
              id="ingest-fallback"
              className={inputClass}
              disabled={busy}
              value={settings?.fallback_category_id ?? ''}
              onChange={(e) => run(
                () => saveEmailIngestSettings({ fallback_category_id: e.target.value || null }),
                { success: 'Fallback category saved.' },
              )}
            >
              <option value="">Uncategorized (created automatically)</option>
              {fallbackOptions.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
            <p className="mt-1 text-xs text-stone-500 dark:text-stone-400">
              Merchants you&apos;ve bought from before get the category you used last time.
            </p>
          </div>

          {/* Card mappings. The form's columns follow this card's width, not the screen's. */}
          <div className="@container">
            <h3 className="mb-2 text-sm font-semibold text-stone-800 dark:text-stone-200">Cards</h3>
            {mappings.length === 0 ? (
              <p className="mb-3 text-sm text-stone-500 dark:text-stone-400">
                No cards yet. Alerts are held until their card is linked to an account.
              </p>
            ) : (
              <ul className="mb-3 divide-y divide-stone-200/60 rounded-xl border border-stone-200/60 dark:divide-stone-700 dark:border-stone-700">
                {mappings.map((m) => (
                  <li key={m.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 truncate text-stone-700 dark:text-stone-300">
                      {issuerLabel(m.issuer)} ••{maskCardLast4(m.card_last4)}
                      <span className="text-stone-400"> → </span>
                      {accountName(m.account_id)}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => deleteAlertCardMapping(m.id), { success: 'Card removed.' })}
                      className={buttonClasses({ variant: 'ghost', size: 'sm' })}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={handleAddMapping} className="grid items-end gap-2 @xs:grid-cols-[minmax(0,1fr)_7rem] @lg:grid-cols-[minmax(0,1fr)_6rem_minmax(0,1fr)_auto]">
              <div>
                <label htmlFor="ingest-issuer" className={labelClass}>Bank</label>
                <select
                  id="ingest-issuer"
                  className={inputClass}
                  value={draft.issuer}
                  onChange={(e) => setDraft((d) => ({ ...d, issuer: e.target.value }))}
                >
                  {ALERT_ISSUERS.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="ingest-last4" className={labelClass}>Last 4</label>
                <input
                  id="ingest-last4"
                  className={inputClass}
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={4}
                  placeholder="1234"
                  value={draft.card_last4}
                  onChange={(e) => setDraft((d) => ({ ...d, card_last4: e.target.value.replace(/\D/g, '').slice(0, 4) }))}
                />
              </div>
              <div>
                <label htmlFor="ingest-account" className={labelClass}>Account</label>
                <select
                  id="ingest-account"
                  className={inputClass}
                  value={draft.account_id}
                  onChange={(e) => setDraft((d) => ({ ...d, account_id: e.target.value }))}
                >
                  <option value="">Choose…</option>
                  {openAccounts.map((a) => <option key={a.id} value={a.id}>{maskAccountName(a.name)}</option>)}
                </select>
              </div>
              <button
                type="submit"
                disabled={busy || !last4Valid || !draft.account_id}
                className={buttonClasses({ variant: 'secondary', size: 'md' })}
              >
                Add card
              </button>
            </form>
          </div>

          {/* Bills. Accounts come from received emails, so there is no number to type. */}
          <div className="@container">
            <h3 className="mb-2 text-sm font-semibold text-stone-800 dark:text-stone-200">Bills</h3>
            {billLinks.length === 0 && unlinkedBills.length === 0 && (
              <p className="text-sm text-stone-500 dark:text-stone-400">
                No bills yet. When one arrives, link it here to the recurring transaction it pays.
              </p>
            )}
            {unlinkedBills.length > 0 && (
              <ul className="mb-3 space-y-2">
                {unlinkedBills.map((bill) => {
                  const key = `${bill.issuer}|${bill.account_last4}|${bill.biller}`;
                  const choice = billChoice[key] ?? '';
                  return (
                    <li key={key} className="rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 dark:border-orange-900 dark:bg-orange-950/40">
                      <p className="text-sm text-stone-800 dark:text-stone-200">
                        {bill.biller} ••{maskCardLast4(bill.account_last4)}
                      </p>
                      <p className="mb-2 text-xs text-stone-600 dark:text-stone-400">
                        {bill.amount == null ? 'No payment due' : formatCurrency(bill.amount)} · due {formatDate(bill.due_date)}
                      </p>
                      <div className="grid items-center gap-2 @sm:grid-cols-[minmax(0,1fr)_auto_auto]">
                        <select
                          aria-label={`Recurring transaction for ${bill.biller}`}
                          className={inputClass}
                          disabled={busy}
                          value={choice}
                          onChange={(e) => setBillChoice((c) => ({ ...c, [key]: e.target.value }))}
                        >
                          <option value="">Choose recurring transaction…</option>
                          {linkableTemplates.map((t) => <option key={t.id} value={t.id}>{t.description}</option>)}
                        </select>
                        <button
                          type="button"
                          disabled={busy || !choice}
                          onClick={() => run(() => linkBill(bill, choice), {
                            alsoTransactions: true,
                            success: (n) => (n > 0 ? 'Bill linked and applied.' : 'Bill linked. The next one will update the recurring transaction.'),
                          })}
                          className={buttonClasses({ variant: 'secondary', size: 'md' })}
                        >
                          Link
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => run(() => dismissUnlinkedBill(bill), { success: 'Bill dismissed.' })}
                          className={buttonClasses({ variant: 'ghost', size: 'md' })}
                        >
                          Dismiss
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {billLinks.length > 0 && (
              <ul className="divide-y divide-stone-200/60 rounded-xl border border-stone-200/60 dark:divide-stone-700 dark:border-stone-700">
                {billLinks.map((l) => (
                  <li key={l.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="min-w-0 break-words text-stone-700 dark:text-stone-300">
                      {l.biller} ••{maskCardLast4(l.account_last4)}
                      <span className="text-stone-400"> → </span>
                      {templateName(l.recurring_template_id)}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => run(() => deleteBillLink(l.id), { success: 'Bill link removed.' })}
                      className={buttonClasses({ variant: 'ghost', size: 'sm' })}
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Waiting alerts */}
          {activity.waitingCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm text-orange-800 dark:border-orange-900 dark:bg-orange-950/40 dark:text-orange-300">
              <span>
                {activity.waitingCount} alert{activity.waitingCount === 1 ? ' is' : 's are'} waiting for a card mapping, an open account or an upcoming recurring transaction.
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => run(retryEmailAlerts, {
                  alsoTransactions: true,
                  success: (n) => (n === 0 ? 'Nothing could be imported yet. Check the cards and bills above.' : `Imported ${n} alert${n === 1 ? '' : 's'}.`),
                })}
                className={buttonClasses({ variant: 'secondary', size: 'sm' })}
              >
                Import now
              </button>
            </div>
          )}

          {/* Recent activity */}
          <div>
            <h3 className="mb-2 text-sm font-semibold text-stone-800 dark:text-stone-200">Recent alerts</h3>
            {activity.recent.length === 0 ? (
              <p className="text-sm text-stone-500 dark:text-stone-400">No alerts processed yet.</p>
            ) : (
              <ul className="divide-y divide-stone-200/60 text-sm dark:divide-stone-700">
                {activity.recent.map((row) => {
                  const status = STATUS_LABELS[row.status] ?? { label: row.status, tone: 'text-stone-500' };
                  const detail = REASON_LABELS[row.reason] ?? row.reason;
                  return (
                    <li key={row.id} className="flex items-start justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-stone-800 dark:text-stone-200">
                          {row.merchant || issuerLabel(row.issuer)}
                          {row.card_last4 && <span className="text-stone-400"> · ••{maskCardLast4(row.card_last4)}</span>}
                        </span>
                        <span className="block text-xs text-stone-500 dark:text-stone-400">
                          {formatDate(row.transaction_date || toDateString(new Date(row.created_at)))}
                          {detail ? ` · ${detail}` : ''}
                        </span>
                      </span>
                      <span className="shrink-0 text-right">
                        {row.amount != null && (
                          <span className="block tabular-nums text-stone-900 dark:text-stone-100">{formatCurrency(row.amount)}</span>
                        )}
                        <span className={`block text-xs font-medium ${status.tone}`}>{status.label}</span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Server configuration helper */}
          <div className="rounded-xl bg-stone-50 px-4 py-3 text-xs text-stone-600 dark:bg-stone-900/60 dark:text-stone-400">
            The ingest service needs your user id as <code>INGEST_USER_ID</code>:{' '}
            <code className="break-all text-stone-800 dark:text-stone-200">{userId}</code>{' '}
            <button type="button" onClick={copyUserId} className="font-semibold text-stone-700 underline underline-offset-2 hover:text-stone-900 dark:text-stone-300 dark:hover:text-stone-100">
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
        </div>
      )}

      {(error || notice) && (
        <p
          role={error ? 'alert' : 'status'}
          className={`mt-4 text-sm ${error ? 'text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}`}
        >
          {error || notice}
        </p>
      )}
    </section>
  );
}
