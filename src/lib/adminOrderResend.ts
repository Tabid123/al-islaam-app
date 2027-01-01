export type ResendableOrder = {
  id?: string;
  status?: string | null;
  delivery_status?: string | null;
  receiver_phone?: string | null;
  package_name?: string | null;
  updated_at?: string | null;
};

export function canResendOrder(order: ResendableOrder) {
  return !!order.id &&
    ['paid', 'completed', 'payment_confirmed', 'failed'].includes(order.status || '') &&
    ['delivered', 'failed', 'timeout', 'verification_required', 'error'].includes(order.delivery_status || '');
}

export function resendNeedsExtraConfirmation(status?: string | null) {
  return status !== 'failed';
}
