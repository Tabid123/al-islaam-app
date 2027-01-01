import { supabase } from '@/integrations/supabase/client';

export type ReceiptPeriod = 'today' | 'week' | 'month' | 'year';
export type ReceiptRow = {
  ledger_id: string; source_kind: string; id: string; tx_id: string | null; status: string | null; amount: number;
  sender_phone?: string; receiver_sim?: string | null; created_at: string | null; paymentProvider?: string;
  sms_body?: string | null; admin_notes?: string | null; matching_strategy?: string | null;
  order: { id?: string; delivery_notes?: string | null; status: string | null; delivery_status: string | null;
    receiver_phone?: string; package_name?: string; payment_source?: string | null; delivered_at?: string | null; updated_at?: string | null; accounting_excluded?: boolean; manual_action_type?: string | null; manual_action_at?: string | null; manual_action_note?: string | null; manual_action_email?: string | null; provider?: { provider_name: string } | null } | null;
};

export const mogadishuDate = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
export function receiptRange(period: ReceiptPeriod, date?: string) {
  const day = date || mogadishuDate();
  const midnight = Date.parse(day + 'T00:00:00+03:00');
  const days = date ? 0 : ({ today: 0, week: 7, month: 30, year: 365 })[period];
  return { start: new Date(midnight - days * 86400000).toISOString(), end: new Date(midnight + 86400000).toISOString() };
}

// A linked order's delivery result is the truth the admin sees in Orders:
// a receipt left 'pending' by a crashed/duplicate invocation must not show
// fake pending when its order already delivered (or failed/cancelled).
export function receiptStatus(r: ReceiptRow): string {
  const status = (r.status || 'pending').toLowerCase();
  // An audit copy is not another delivered payment, even when linked to its order.
  if (status === 'duplicate') return 'duplicate';
  const delivery = (r.order?.delivery_status || '').toLowerCase();
  if (r.order?.status === 'cancelled') return 'cancelled';
  if (r.order && delivery) return delivery;
  return status;
}

export function isFailedDeliveryStatus(status: string): boolean {
  return ['failed', 'timeout', 'error'].includes(status);
}

export function isPendingDeliveryStatus(status: string): boolean {
  return ['pending', 'processing', 'queued', 'scheduled', 'verification_required', 'pending_payment'].includes(status);
}

export function summarizeReceipts(rows: ReceiptRow[]) {
  const counted = new Set<string>();
  const counts: Record<string, number> = {};
  let total = 0, amount = 0, failed = 0, pending = 0;
  for (const r of rows) {
    const status = receiptStatus(r);
    counts[status] = (counts[status] || 0) + 1;
    if (status === 'duplicate') continue;
    const key = r.tx_id?.trim() ? 'tx:' + r.tx_id.trim() : 'receipt:' + r.id;
    if (counted.has(key)) continue;
    counted.add(key);
    total++;
    if (!r.order?.accounting_excluded) amount += Number(r.amount || 0);
    if (isFailedDeliveryStatus(status)) failed++;
    if (isPendingDeliveryStatus(status)) pending++;
  }
  return { total, amount, failed, pending, counts };
}

// No status filter or inner join: unmatched, blocked and unlinked receipts must remain visible.
// Page past the REST row limit. Dashboard fetches only the fields needed for counts.
export async function loadReceiptLedger(period: ReceiptPeriod, date?: string, details = false): Promise<ReceiptRow[]> {
  const { start, end } = receiptRange(period, date);
  const fields = details
    ? 'ledger_id,source_kind,id,tx_id,status,amount,sender_phone,receiver_sim,created_at,sms_body,admin_notes,matching_strategy,payment_provider,order'
    : 'ledger_id,source_kind,id,tx_id,status,amount,created_at,order';
  const rows: ReceiptRow[] = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const { data, error } = await (supabase as any).from('admin_payment_ledger').select(fields)
      .gte('created_at', start).lt('created_at', end)
      .order('created_at', { ascending: false }).order('ledger_id', { ascending: false })
      .range(offset, offset + size - 1);
    if (error) throw error;
    const page = (data || []).map((row: any) => ({ ...row, paymentProvider: row.payment_provider || undefined })) as ReceiptRow[];
    rows.push(...page);
    if (page.length < size) break;
  }
  if (details && rows.length) {
    const orderIds = [...new Set(rows.flatMap(row => row.order?.id ? [row.order.id] : []))];
    const sources = new Map<string, { payment_source: string | null; delivered_at: string | null; updated_at: string | null }>();
    for (let offset = 0; offset < orderIds.length; offset += 100) {
      const { data, error } = await supabase.from('orders').select('id,payment_source,delivered_at,updated_at').in('id', orderIds.slice(offset, offset + 100));
      if (error) throw error;
      for (const order of data || []) sources.set(order.id, order);
    }
    for (const row of rows) {
      const order = row.order?.id && sources.get(row.order.id);
      if (order && row.order) Object.assign(row.order, order);
    }

    const { data: providers } = await supabase.from('payment_providers_config').select('provider_name,payment_number');
    const phoneKey = (value: string | null | undefined) => {
      const digits = (value || '').replace(/\D/g, '');
      return digits.length >= 9 ? digits.slice(-9) : '';
    };
    for (const row of rows) {
      const sim = (row.receiver_sim || '').trim();
      const key = phoneKey(sim);
      const provider = providers?.find(p => (key && phoneKey(p.payment_number) === key) || p.provider_name.toLowerCase() === sim.toLowerCase());
      if (provider && !row.paymentProvider) row.paymentProvider = provider.provider_name;
    }
  }
  return rows;
}
