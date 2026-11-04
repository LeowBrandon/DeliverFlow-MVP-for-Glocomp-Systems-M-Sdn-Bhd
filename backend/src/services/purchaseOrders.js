// Immutable historical snapshots can still contain only the original scalar.
export function purchaseOrders(order) {
  return Array.isArray(order?.po_numbers)?order.po_numbers:order?.po_number?[order.po_number]:[];
}
export const purchaseOrderText=order=>purchaseOrders(order).join(', ')||'Not provided';
