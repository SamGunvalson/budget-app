import { useCallback, useMemo, useState } from 'react';
import { formatCurrency, maskAccountName } from '../../utils/helpers';
import { CATEGORY_FALLBACK_COLOR } from '../../constants/chartColors';
import { computeGroupNet, computeSignedNet, groupTransactions } from '../../utils/transactionGrouping';

const SHORT_MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const EMPTY_LOOKUP = new Map();

function weekLabel(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  const m = SHORT_MONTHS[d.getMonth() + 1];
  const day = d.getDate();
  return `Week of ${m} ${day}`;
}

function formatShortDate(dateStr) {
  const [, m, d] = dateStr.split('-');
  return `${SHORT_MONTHS[Number(m)]} ${Number(d)}`;
}

/** The amount the forecast actually uses: a replaced placeholder counts at its calculated amount. */
function effectiveTx(tx) {
  return tx._replacedWith != null ? { ...tx, amount: tx._replacedWith } : tx;
}

function statusLabel(tx) {
  if (tx._synthetic === 'hypothetical') return 'test item';
  if (tx._synthetic === 'settlement') return 'statement payment (forecast)';
  if (tx._replacedWith != null) return 'placeholder → statement balance';
  return tx.status === 'projected' ? 'projected' : 'pending';
}

function statusClass(tx) {
  if (tx._synthetic === 'hypothetical') return 'font-semibold text-teal-600 dark:text-teal-400';
  if (tx._synthetic === 'settlement' || tx._replacedWith != null) return 'font-semibold text-violet-600 dark:text-violet-400';
  return 'text-stone-400 dark:text-stone-400';
}

const amountClass = (isIncome) => (isIncome
  ? 'text-emerald-600 dark:text-emerald-400'
  : 'text-red-600 dark:text-red-400');

const ROW = 'flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-stone-50 dark:hover:bg-stone-700/40';

/** The label a group shows: a description shared by every child wins (as on the Transactions page). */
function groupDisplayLabel({ children, label }) {
  const firstDesc = children[0]?.description || '';
  return firstDesc && children.every((c) => c.description === firstDesc) ? firstDesc : label;
}

const sameText = (a, b) => (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();

function TransactionRow({ tx, onViewTransaction, nested = false, groupLabel = null }) {
  // Nested rows lead with the description; name the payee too unless the
  // group label (or the description) already does.
  const nestedPayee = nested && tx.description && tx.payee
    && !sameText(tx.payee, tx.description) && !sameText(tx.payee, groupLabel)
    ? tx.payee
    : null;

  return (
    <button
      type="button"
      disabled={Boolean(tx._synthetic)}
      onClick={() => onViewTransaction?.(tx.account_id || tx.accounts?.id)}
      className={`${ROW} disabled:cursor-default ${nested ? 'bg-stone-50/50 pl-11 dark:bg-stone-900/20' : ''}`}
    >
      <span
        className="h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: tx.categories?.color || CATEGORY_FALLBACK_COLOR }}
      />

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-stone-800 dark:text-stone-200">
          {nested
            ? tx.description || tx.payee || 'Unnamed'
            : tx.payee || tx.description || 'Unnamed'}
        </p>
        <p className="truncate text-[11px] text-stone-400 dark:text-stone-400">
          {!nested && formatShortDate(tx.transaction_date)}
          {nestedPayee}
          {tx.accounts?.name && (
            <span className={nested && !nestedPayee ? '' : 'ml-1.5'}>
              {nested && !nestedPayee ? '' : '· '}{maskAccountName(tx.accounts.name)}
            </span>
          )}
          {tx.categories?.name && <span className="ml-1.5">· {tx.categories.name}</span>}
        </p>
      </div>

      <div className="shrink-0 text-right">
        {tx._replacedWith != null ? (
          <p className="text-sm font-bold tabular-nums text-stone-700 dark:text-stone-200">
            <span className="mr-1.5 text-xs font-medium text-stone-400 line-through">
              {formatCurrency(Math.abs(tx.amount))}
            </span>
            {tx.is_income ? '+' : '−'}{formatCurrency(tx._replacedWith)}
          </p>
        ) : (
          <p className={`text-sm font-bold tabular-nums ${amountClass(tx.is_income)}`}>
            {tx.is_income ? '+' : '−'}{formatCurrency(Math.abs(tx.amount))}
          </p>
        )}
        <p className={`text-[10px] ${statusClass(tx)}`}>{statusLabel(tx)}</p>
      </div>
    </button>
  );
}

function GroupRow({ group, isExpanded, onToggle }) {
  const { children, label, isRecurringGroup, categoryColor, date } = group;
  const allTransfers = children.every((c) => c.categories?.type === 'transfer');
  const hasTransfer = children.some((c) => c.categories?.type === 'transfer');
  const isMixedWithTransfers = hasTransfer && !allTransfers;
  // All-transfer groups show the amount moved; otherwise the selected accounts' net.
  const effective = children.map(effectiveTx);
  const net = allTransfers ? computeGroupNet(effective) : computeSignedNet(effective);
  const isPositive = net >= 0;
  const displayLabel = groupDisplayLabel({ children, label });

  const accountNames = [...new Set(children.map((c) => c.accounts?.name).filter(Boolean))];
  const accountText = accountNames.length === 1
    ? maskAccountName(accountNames[0])
    : accountNames.length > 1 ? `${accountNames.length} accounts` : null;
  const hasProjected = children.some((c) => c.status === 'projected');

  return (
    <button type="button" aria-expanded={isExpanded} onClick={onToggle} className={ROW}>
      <svg
        className={`h-3.5 w-3.5 shrink-0 text-stone-400 transition-transform dark:text-stone-400 ${isExpanded ? 'rotate-90' : ''}`}
        fill="none"
        viewBox="0 0 24 24"
        strokeWidth={2.5}
        stroke="currentColor"
        aria-hidden="true"
      >
        <path strokeLinecap="round" strokeLinejoin="round" d="M8.25 4.5l7.5 7.5-7.5 7.5" />
      </svg>
      <span
        className="-ml-1 h-2.5 w-2.5 shrink-0 rounded-full"
        style={{ backgroundColor: categoryColor || CATEGORY_FALLBACK_COLOR }}
      />

      <div className="min-w-0 flex-1">
        <p className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-semibold text-stone-800 dark:text-stone-200">{displayLabel}</span>
          <span className="shrink-0 rounded-full bg-stone-200 px-1.5 py-0.5 text-[10px] font-medium text-stone-600 dark:bg-stone-700 dark:text-stone-400">
            {children.length}
          </span>
          {isRecurringGroup && (
            <span className="shrink-0 text-[10px] font-semibold text-violet-500 dark:text-violet-400" title="Recurring group">↻</span>
          )}
        </p>
        <p className="truncate text-[11px] text-stone-400 dark:text-stone-400">
          {formatShortDate(date)}
          {accountText && <span className="ml-1.5">· {accountText}</span>}
        </p>
      </div>

      <div className="shrink-0 text-right">
        <p className={`text-sm font-bold tabular-nums ${allTransfers ? 'text-stone-700 dark:text-stone-200' : amountClass(isPositive)}`}>
          {allTransfers ? '' : isPositive ? '+' : '−'}{formatCurrency(Math.abs(net))}
        </p>
        <p className="text-[10px] text-stone-400 dark:text-stone-400">
          {allTransfers ? 'transfer' : isMixedWithTransfers ? 'net after transfers' : hasProjected ? 'projected' : 'pending'}
        </p>
      </div>
    </button>
  );
}

/**
 * UpcomingTransactions — pending/projected transactions by week, with
 * recurring-group children and same-payee/same-day rows collapsed into
 * expandable groups (the same rules as the Transactions page).
 *
 * Props:
 *  - transactions: Array<{ id, transaction_date, description, payee, amount, is_income, status, recurring_template_id, categories, accounts }>
 *    Forecast-only rows set `_synthetic: 'hypothetical' | 'settlement'` and are
 *    not clickable. Placeholder payments the forecast replaces carry
 *    `_replacedWith` (cents) — the calculated amount.
 *  - templateLookup: buildTemplateLookup() map for recurring-group grouping
 *  - onViewTransaction: (accountId: string) => void
 */
export default function UpcomingTransactions({ transactions = [], templateLookup = EMPTY_LOOKUP, onViewTransaction }) {
  const [expanded, setExpanded] = useState(() => new Set());
  const toggle = useCallback((key) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const weeks = useMemo(() => {
    if (!transactions.length) return [];
    const map = {};
    for (const tx of transactions) {
      // Monday of the transaction's week
      const d = new Date(tx.transaction_date + 'T00:00:00');
      const day = d.getDay();
      const monday = new Date(d);
      monday.setDate(d.getDate() - day + (day === 0 ? -6 : 1));
      const key = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`;
      if (!map[key]) map[key] = { weekStart: key, label: weekLabel(key), items: [] };
      map[key].items.push(tx);
    }
    return Object.values(map)
      .sort((a, b) => a.weekStart.localeCompare(b.weekStart))
      .map((week) => ({ ...week, rows: groupTransactions(week.items, templateLookup) }));
  }, [transactions, templateLookup]);

  const heading = (
    <p className="mb-2 px-1 text-[11px] font-semibold uppercase tracking-[0.12em] text-stone-600 dark:text-stone-300">
      Upcoming Transactions
    </p>
  );

  if (!transactions.length) {
    return (
      <div className="mt-6">
        {heading}
        <p className="py-6 text-center text-sm text-stone-400 dark:text-stone-400">
          No upcoming transactions found for selected accounts.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-6">
      {heading}
      <div className="space-y-4">
        {weeks.map((week) => (
          <div key={week.weekStart}>
            <p className="mb-1.5 text-xs font-semibold text-stone-500 dark:text-stone-400">{week.label}</p>
            <div className="divide-y divide-stone-100 overflow-hidden rounded-xl border border-stone-200/60 bg-white/60 shadow-sm dark:divide-stone-700 dark:border-stone-700 dark:bg-stone-800/60">
              {week.rows.map((row) => {
                if (row.type === 'transaction') {
                  return <TransactionRow key={row.transaction.id} tx={row.transaction} onViewTransaction={onViewTransaction} />;
                }
                const isExpanded = expanded.has(row.groupKey);
                return (
                  <div key={row.groupKey} className="divide-y divide-stone-100 dark:divide-stone-700">
                    <GroupRow group={row} isExpanded={isExpanded} onToggle={() => toggle(row.groupKey)} />
                    {isExpanded && row.children.map((tx) => (
                      <TransactionRow
                        key={tx.id}
                        tx={tx}
                        onViewTransaction={onViewTransaction}
                        nested
                        groupLabel={groupDisplayLabel(row)}
                      />
                    ))}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
