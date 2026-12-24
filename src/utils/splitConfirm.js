/**
 * The transaction whose amount and date a confirmed recurring payment is split
 * on. A linked-account template makes two legs that share the template id, and
 * only the main (budget-impacting) leg is split. When the companion leg was the
 * one confirmed, this returns the main leg instead.
 *
 * @param {Object} confirmed the confirmed row, with its `categories` join
 * @param {{ category_id: string }} template
 * @param {Object[]} transactions rows to look for the main leg in
 * @returns {Object|null} null when the main leg is not among `transactions`
 */
export function splitSourceTransaction(confirmed, template, transactions) {
  const isCompanionLeg =
    confirmed.transfer_group_id &&
    confirmed.categories?.type === "transfer" &&
    confirmed.category_id !== template.category_id;
  if (!isCompanionLeg) return confirmed;
  return (
    transactions.find(
      (t) =>
        t.id !== confirmed.id &&
        t.transfer_group_id === confirmed.transfer_group_id,
    ) ?? null
  );
}
