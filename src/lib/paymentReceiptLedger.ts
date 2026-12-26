import { supabase } from '@/integrations/supabase/client';

export type ReceiptPeriod = 'today' | 'week' | 'month' | 'year';
export type ReceiptRow = {
  ledger_id: string; source_kind: string; id: string; tx_id: string | null; status: string | null; amount: number;
  sender_phone?: string; receiver_sim?: string | null; created_at: string | null; paymentProvider?: string;
  sms_body?: string | null; admin_notes?: string | null; matching_strategy?: string | null;
  order: { id?: string; delivery_notes?: string | null; status: string | null; delivery_status: string | null;
    receiver_phone?: string; package_name?: string; accounting_excluded?: boolean; manual_action_type?: string | null; manual_action_at?: string | null; manual_action_note?: string | null; manual_action_email?: string | null; provider?: { provider_name: string } | null } | null;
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
  if (status === 'duplicate') return 'duplicate';
  const delivery = (r.order?.delivery_status || '').toLowerCase();
  if (r.order?.status === 'cancelled') return 'cancelled';
  if (r.order && ['delivered', 'failed', 'cancelled'].includes(delivery)) return delivery;
  if (status !== 'matched') return status;
  return delivery || 'matched';
}

// Pending receipt whose payment SMS also landed on another SIM and
// matched/delivered there (same sender + amount, 5 min, other receiver):
// a duplicate twin, never counted. tx_id differs per SIM, so ignore it.
export function duplicateTwinIds(rows: ReceiptRow[]): Set<string> {
  const ids = new Set<string>();
  for (const r of rows) {
    if ((r.status || '').toLowerCase() !== 'pending' || r.order) continue;
    const t = Date.parse(r.created_at || '');
    const twin = rows.some(m => m.id !== r.id && receiptStatus(m) === 'delivered'
      && m.sender_phone === r.sender_phone && Number(m.amount) === Number(r.amount)
      && (m.receiver_sim || '') !== (r.receiver_sim || '')
      && Math.abs(Date.parse(m.created_at || '') - t) <= 300000);
    if (twin) ids.add(r.ledger_id);
  }
  return ids;
}

export function summarizeReceipts(rows: ReceiptRow[]) {
  const twins = duplicateTwinIds(rows);
  const counted = new Set<string>();
  const counts: Record<string, number> = {};
  let total = 0, amount = 0, failed = 0, pending = 0;
  for (const r of rows) {
    const status = twins.has(r.ledger_id) ? 'duplicate' : receiptStatus(r);
    counts[status] = (counts[status] || 0) + 1;
    if (status === 'duplicate') continue;
    const key = r.tx_id?.trim() ? 'tx:' + r.tx_id.trim() : 'receipt:' + r.id;
    if (counted.has(key)) continue;
    counted.add(key);
    total++;
    if (!r.order?.accounting_excluded) amount += Number(r.amount || 0);
    if (['failed', 'timeout', 'error'].includes(status)) failed++;
    if (['pending', 'processing', 'queued', 'scheduled', 'verification_required', 'pending_payment'].includes(status)) pending++;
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
