// Approval is a display distinction, not a new order or accounting status.
export type OrderApprovalInfo = {
  delivery_status?: string | null;
  status?: string | null;
  manual_action_type?: string | null;
  manual_action_at?: string | null;
  manual_action_email?: string | null;
  manual_action_note?: string | null;
  payment_source?: string | null;
  accounting_excluded?: boolean;
};

export function isManuallyApproved(order?: OrderApprovalInfo | null): boolean {
  if (!order || order.delivery_status !== 'delivered' || order.status === 'cancelled') return false;
  // Do not infer an approval merely because an order was delivered or non-financial.
  return order.manual_action_type === 'approved' || (!order.manual_action_type &&
    (order.accounting_excluded === true || ['offline_unmatched_approved', 'offline_unmatched_approved_excluded'].includes(order.payment_source || '')));
}

export function formatApprovalTime(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    timeZone: 'Africa/Mogadishu', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  });
}
