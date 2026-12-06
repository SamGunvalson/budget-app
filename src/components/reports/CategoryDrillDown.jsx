import { useState, useMemo } from 'react';
import TransactionList from '../transactions/TransactionList';
import TransactionForm from '../transactions/TransactionForm';
import BulkActionBar from '../transactions/BulkActionBar';
import Modal, { ConfirmDeleteModal } from '../common/Modal';
import useTransactionManager from '../../hooks/useTransactionManager';
import { formatCurrency } from '../../utils/helpers';
import { signedCategoryTotal } from '../../utils/reportRules';
import { visibleSelection } from '../../utils/selectionRules';
import { transferEditProps } from '../../utils/transactionFormRules';
import { useAccounts } from '../../hooks/queries';

/**
 * Expandable drill-down panel that shows the full-featured TransactionList
 * for a specific category, rendered inline below a report element.
 *
 * @param {{
 *   transactions: Array,
 *   categories: Array,
 *   categoryName: string,
 *   categoryColor: string,
 *   onClose: () => void,
 *   onDataChanged: () => void,
 *   setAllTransactions: Function,
 *   companionSource?: Array,
 *   embedded?: boolean,
 * }} props
 *
 * `companionSource`: rows to search for the other leg of a transfer being
 * edited (the leg is usually outside `transactions`, which is one category).
 * Defaults to `transactions`.
 *
 * `embedded`: inside a Modal that already shows the title and a close button,
 * drop the panel frame and the header's name/close, keeping the count/total.
 */
export default function CategoryDrillDown({
  transactions,
  categories,
  categoryName,
  categoryColor,
  onClose,
  onDataChanged,
  setAllTransactions,
  companionSource,
  embedded = false,
}) {
  // We manage a local copy that stays in sync with the parent's data.
  // The hook mutates via setAllTransactions (the parent's setter for the
  // full array), so changes propagate upward automatically.
  const mgr = useTransactionManager({
    transactions,
    setTransactions: setAllTransactions,
    onError: (msg) => setError(msg),
    onDataChanged,
  });

  const [error, setError] = useState('');
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data ?? [];

  // The selection can outlive its rows (e.g. turning off Include upcoming
  // hides pending ones), so bulk actions only ever touch the visible part.
  const visibleSelectedIds = useMemo(
    () => visibleSelection(mgr.selectedIds, transactions),
    [mgr.selectedIds, transactions],
  );

  // The drill-down has no partner-split flow; drop the form's flag.
  const withoutSplit = (handler) => (values) => {
    const next = { ...values };
    delete next.isSplit;
    return handler(next);
  };

  // Sort the transactions locally
  const sorted = useMemo(() => {
    const result = [...transactions];
    result.sort((a, b) => {
      let aVal, bVal;
      switch (mgr.sortColumn) {
        case 'transaction_date':
          aVal = a.transaction_date;
          bVal = b.transaction_date;
          break;
        case 'description':
          aVal = (a.description || '').toLowerCase();
          bVal = (b.description || '').toLowerCase();
          break;
        case 'payee':
          aVal = (a.payee || '').toLowerCase();
          bVal = (b.payee || '').toLowerCase();
          break;
        case 'category':
          aVal = (a.categories?.name || '').toLowerCase();
          bVal = (b.categories?.name || '').toLowerCase();
          break;
        case 'amount':
          aVal = Math.abs(a.amount);
          bVal = Math.abs(b.amount);
          break;
        default:
          aVal = a.transaction_date;
          bVal = b.transaction_date;
      }
      if (aVal < bVal) return mgr.sortDirection === 'asc' ? -1 : 1;
      if (aVal > bVal) return mgr.sortDirection === 'asc' ? 1 : -1;
      return 0;
    });
    return result;
  }, [transactions, mgr.sortColumn, mgr.sortDirection]);

  // Signed by classification so refunds / income debits subtract, matching the parent row.
  const totalAmount = signedCategoryTotal(transactions);

  return (
    <div className={embedded ? '' : 'animate-fade-in-up mt-3 overflow-clip rounded-2xl border border-amber-200/60 bg-amber-50/30 shadow-inner dark:border-amber-800/60 dark:bg-amber-950/30'}>
      {/* Header */}
      {embedded ? (
        <p className="px-3 text-xs text-stone-500 dark:text-stone-400">
          {transactions.length} transaction{transactions.length !== 1 ? 's' : ''} · {formatCurrency(totalAmount)}
        </p>
      ) : (
      <div className="flex items-center justify-between border-b border-amber-200/40 bg-white/60 px-5 py-3 dark:border-amber-800/40 dark:bg-stone-800/60">
        <div className="flex items-center gap-3">
          <span
            className="h-3.5 w-3.5 shrink-0 rounded-full shadow-sm"
            style={{ backgroundColor: categoryColor }}
          />
          <div>
            <h4 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{categoryName}</h4>
            <p className="text-xs text-stone-500 dark:text-stone-400">
              {transactions.length} transaction{transactions.length !== 1 ? 's' : ''} · {formatCurrency(totalAmount)}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-stone-400 transition-colors hover:bg-stone-100 hover:text-stone-600 focus:outline-none focus:ring-2 focus:ring-amber-500 dark:text-stone-400 dark:hover:bg-stone-700 dark:hover:text-stone-300"
          title="Close"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={2} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      )}

      {/* Error */}
      {error && (
        <div className="mx-5 mt-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2 text-sm font-medium text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400">
          <span className="mr-1.5">⚠</span>{error}
        </div>
      )}

      {/* Transaction list */}
      <div className="px-3 py-3">
        <TransactionList
          pageScroll={!embedded}
          transactions={sorted}
          onEdit={mgr.setEditingTransaction}
          onDelete={mgr.setDeletingTransaction}
          sortColumn={mgr.sortColumn}
          sortDirection={mgr.sortDirection}
          onSort={mgr.handleSort}
          selectedIds={visibleSelectedIds}
          onToggleSelect={mgr.handleToggleSelect}
          onSelectAll={() => mgr.handleSelectAll(sorted)}
          onClearSelection={() => mgr.handleSelectAll([])}
          pendingEdits={mgr.pendingEdits}
          onCellEdit={mgr.handleCellEdit}
          categories={categories}
          emptyMessage="No transactions in this category."
        />
      </div>

      {/* Pending edits save bar */}
      {mgr.pendingEdits.size > 0 && (
        <div className="mx-3 mb-3 animate-fade-in-up">
          <div className="flex items-center justify-between rounded-2xl border border-amber-300/60 bg-amber-50 px-5 py-3 shadow-lg shadow-amber-100/50 dark:border-amber-700/60 dark:bg-amber-950 dark:shadow-none">
            <span className="text-sm font-medium text-amber-800 dark:text-amber-400">
              {mgr.pendingEdits.size} unsaved change{mgr.pendingEdits.size !== 1 ? 's' : ''}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={mgr.handleDiscardEdits}
                disabled={mgr.isSavingEdits}
                className="rounded-xl border border-stone-200 bg-white px-4 py-2 text-sm font-medium text-stone-600 shadow-sm transition-all hover:bg-stone-50 focus:outline-none focus:ring-2 focus:ring-amber-500 disabled:opacity-50 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300 dark:hover:bg-stone-700"
              >
                Discard
              </button>
              <button
                type="button"
                onClick={mgr.handleSaveAllEdits}
                disabled={mgr.isSavingEdits}
                className="rounded-xl bg-amber-500 px-4 py-2 text-sm font-semibold text-stone-950 shadow-md shadow-amber-200/50 dark:shadow-none dark:hover:shadow-none transition-all hover:bg-amber-600 hover:shadow-lg focus:outline-none focus:ring-2 focus:ring-amber-500 active:scale-[0.98] disabled:opacity-50"
              >
                {mgr.isSavingEdits ? 'Saving…' : 'Save All'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk action bar. The wrapper is the sticky element: BulkActionBar's
          own `sticky` has no room to move inside a wrapper of its own height,
          so the bar used to sit below the fold while rows were selected. */}
      {visibleSelectedIds.size > 0 && (
        <div className="sticky bottom-0 z-20 px-3 pb-3 mobile:bottom-[var(--bottom-chrome,0px)]">
          <BulkActionBar
            selectedCount={visibleSelectedIds.size}
            categories={categories}
            onRecategorize={(categoryId) => mgr.handleBulkRecategorize(categoryId, visibleSelectedIds)}
            onDelete={() => mgr.handleBulkDelete(visibleSelectedIds)}
            onDeselectAll={() => mgr.handleSelectAll([])}
            isBusy={mgr.isBulkBusy}
          />
        </div>
      )}

      {/* Edit modal */}
      {mgr.editingTransaction && (
        <Modal title="Edit Transaction" onClose={() => mgr.setEditingTransaction(null)}>
          <TransactionForm
            key={mgr.editingTransaction.id}
            categories={categories}
            accounts={accounts}
            initialValues={mgr.editingTransaction}
            onSubmit={withoutSplit(mgr.handleUpdate)}
            onSubmitTransfer={mgr.handleUpdateTransfer}
            onSubmitAsymmetricTransfer={mgr.handleUpdateAsymmetricTransfer}
            onSubmitLinkedTransfer={withoutSplit(mgr.handleUpdateLinkedTransfer)}
            onSubmitAdjustment={mgr.handleUpdateAdjustment}
            onCancel={() => mgr.setEditingTransaction(null)}
            isEditing
            {...transferEditProps(mgr.editingTransaction, companionSource ?? transactions)}
          />
        </Modal>
      )}

      {/* Confirm delete */}
      {mgr.deletingTransaction && (
        <ConfirmDeleteModal
          transaction={mgr.deletingTransaction}
          onConfirm={mgr.handleDeleteConfirm}
          onCancel={() => mgr.setDeletingTransaction(null)}
          isDeleting={!!mgr.isDeletingId}
        />
      )}
    </div>
  );
}
