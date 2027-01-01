import { useState, useEffect, useRef } from 'react';
import { canResendOrder, resendNeedsExtraConfirmation, type ResendableOrder } from '@/lib/adminOrderResend';
import { orderSourceLabels, orderSourceOptions, type OrderSource, type OrderSourceFilter } from '@/lib/orderSource';
import { supabase } from '@/integrations/supabase/client';
import {
  ShieldCheck, Search, Loader2, Upload, DollarSign, Calendar, Phone, Hash, FileText, Clock,
  CheckCircle, XCircle, Package, Users, UserPlus, Smartphone, Ban, Globe, Pencil, Power, Trash2, Eye, RotateCcw,
  Plus, Image, Star, CreditCard, Settings, Code, ChevronDown, User, Send,
} from 'lucide-react';
import { toast } from 'sonner';
import { useProviderResponseMessages, matchProviderMessage } from '@/lib/providerMessages';

// Re-export icons for child views
export {
  Search, Loader2, Upload, DollarSign, Calendar, Phone, Hash, FileText, Clock,
  CheckCircle, XCircle, Package, Users, UserPlus, Smartphone, Ban, Globe, Pencil, Power, Trash2, Eye, RotateCcw,
  Plus, Image, Star, CreditCard, Settings, Code, ChevronDown, User, Send,
};

// ========== HELPERS ==========
export const formatPhone = (phone: string) => {
  if (!phone) return '';
  // Display phone numbers as plain digits (no dashes)
  return phone.replace(/\D/g, '');
};
export const formatDate = (dateStr: string) => new Date(dateStr).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: '2-digit' });
export const formatTime = (dateStr: string) => new Date(dateStr).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
export const formatTimeAgo = (dateStr: string | null) => {
  if (!dateStr) return 'Never';
  const mins = Math.floor((Date.now() - new Date(dateStr).getTime()) / 60000);
  if (mins < 1) return 'Hadda';
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
};
export const normalizePhone = (phone: string) => {
  const clean = phone.replace(/\D/g, '');
  if (clean.startsWith('252') && clean.length >= 12) return clean.slice(3);
  if (clean.length === 10 && clean.startsWith('0')) return clean.slice(1);
  return clean;
};

// ========== LAZY FALLBACK ==========
export const LazyFallback = () => (
  <div className="flex justify-center items-center py-16">
    <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
  </div>
);

// ========== STAT CARDS ROW ==========
export const StatCardsRow = ({ cards }: { cards: { label: string; value: string | number; icon: any; color: string }[] }) => (
  <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
    {cards.map((s, i) => (
      <div key={i} className="min-w-[90px] bg-white dark:bg-gray-800 rounded-xl border p-2.5 text-center flex-shrink-0 shadow-sm">
        <div className={`w-7 h-7 ${s.color} rounded-full mx-auto flex items-center justify-center mb-1`}>
          <s.icon className="w-3.5 h-3.5 text-white" />
        </div>
        <div className="text-base font-bold text-gray-900 dark:text-white">{s.value}</div>
        <div className="text-[9px] text-gray-500 leading-tight">{s.label}</div>
      </div>
    ))}
  </div>
);

// ========== FILTER ROW ==========
export const FilterRow = ({ filters, activeKey, onSelect, activeColor = 'bg-purple-600' }: {
  filters: { key: string; label: string; count: number }[];
  activeKey: string;
  onSelect: (key: string) => void;
  activeColor?: string;
}) => (
  <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
    {filters.map(f => (
      <button key={f.key} onClick={() => onSelect(f.key)}
        className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 transition-all ${activeKey === f.key ? `${activeColor} text-white shadow-md` : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border'}`}>
        {f.label} <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${activeKey === f.key ? 'bg-white/25' : 'bg-gray-100 dark:bg-gray-700'}`}>{f.count}</span>
      </button>
    ))}
  </div>
);

export const OrderSourceBadge = ({ source }: { source: OrderSource }) => (
  <span className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-bold ${{
    online: 'bg-blue-100 text-blue-700', offline: 'bg-orange-100 text-orange-700',
    autotop: 'bg-cyan-100 text-cyan-700', manual: 'bg-purple-100 text-purple-700',
    unknown: 'bg-gray-100 text-gray-600',
  }[source]}`}>{orderSourceLabels[source]}</span>
);
export const OrderSourceFilters = ({ value, onChange, isSo }: {
  value: OrderSourceFilter; onChange: (source: OrderSourceFilter) => void; isSo: boolean;
}) => (
  <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scrollbar-none text-[11px]">
    <span className="shrink-0 text-gray-500">{isSo ? 'Isha:' : 'Source:'}</span>
    {orderSourceOptions.map(source => (
      <button key={source} type="button" aria-pressed={value === source} onClick={() => onChange(source)}
        className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-1 font-medium ${value === source ? 'bg-purple-600 text-white' : 'border bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300'}`}>
        {source === 'all' ? (isSo ? 'Dhammaan' : 'All') : orderSourceLabels[source]}
      </button>
    ))}
  </div>
);

// ========== SEARCH INPUT ==========
export const SearchInput = ({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) => (
  <div className="relative">
    <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
    <input value={value} onChange={e => onChange(e.target.value)} placeholder={placeholder}
      className="w-full pl-9 pr-3 py-2 rounded-lg bg-white dark:bg-gray-800 border text-sm outline-none" />
  </div>
);

// Both Orders and All Transactions use the same final delivery labels.
export const formatOrderDeliveryStatus = (status: string) => status === 'verification_required' ? 'Xaqiijin ayaa loo baahan yahay' : status ? status[0].toUpperCase() + status.slice(1) : '—';

// Display-only translations: retain the original carrier response and status in storage.
export const formatVerificationStatus = (status: string) => status === 'verification_required' ? 'Xaqiijin ayaa loo baahan yahay' : status;
export const formatDeliveryMessage = (message: string) => {
  const normalized = message.trim().replace(/^["“”]+|["“”]+$/g, '').trim();
  return /^no accounts found for this subscriber[.!]?$/i.test(normalized) ? 'Lambarkan wax akoon ah looma helin.' : message;
};

// ========== INVOICE ROW ==========
export const InvoiceRow = ({ icon: Icon, label, value, color }: { icon: any; label: string; value: string; color: string }) => (
  <div className="flex items-center gap-2 py-1.5 border-b border-dashed border-purple-100 dark:border-purple-900/30 last:border-0">
    <Icon className={`w-3.5 h-3.5 ${color} shrink-0`} />
    <span className="text-[10px] text-gray-400 w-20 shrink-0">{label}</span>
    <span className="text-xs font-medium text-gray-700 dark:text-gray-200 flex-1 text-right">{value || '—'}</span>
  </div>
);


// ========== RESEND AUDIT ==========
// Shows who resent an order, when, and the latest resend result. Audit rows
// are written server-side by record_admin_order_retry inside the retry RPC.
// One card per resend: closed shows its number and (for the latest) result
// status; opening it shows that resend's own data only.
const ResendCard = ({ title, status, children }: {
  title: string; status?: string | null; children: React.ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  return (
    <div className="bg-orange-50 dark:bg-orange-900/20 rounded-lg border border-orange-200 dark:border-orange-800 overflow-hidden">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="w-full flex items-center justify-between px-2 py-2 text-left active:bg-orange-100/60 dark:active:bg-orange-900/40">
        <span className="text-[11px] text-orange-600 font-semibold">
          🔁 {title}
          {status && <span className="ml-1.5 font-medium text-orange-500">· {formatVerificationStatus(status)}</span>}
        </span>
        <ChevronDown className={`w-4 h-4 text-orange-500 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && <div className="px-2 pb-2 space-y-1.5">{children}</div>}
    </div>
  );
};

export const OrderRetryAudit = ({ orderId, isSo, result }: {
  orderId?: string | null; isSo: boolean;
  result?: { status?: string | null; response?: string | null; at?: string | null } | null;
}) => {
  type AuditEntry = { id: string; requested_at: string; requested_by: string; requested_email: string | null; previous_status?: string | null; previous_response?: string | null; previous_result_at?: string | null; result_status: string | null; result_response: string | null; result_at: string | null };
  const [audit, setAudit] = useState<{ entries: AuditEntry[]; count: number } | null>(null);
  const [auditError, setAuditError] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setAudit(null);
    setAuditError(false);
    if (!orderId) return;
    const load = async () => {
      const { data, count, error } = await (supabase as any).from('admin_order_retry_audit')
        .select('id,requested_at,requested_by,requested_email,previous_status,previous_response,previous_result_at,result_status,result_response,result_at', { count: 'exact' }).eq('order_id', orderId)
        .order('requested_at', { ascending: false }).order('id', { ascending: false }).limit(20);
      if (cancelled) return;
      if (error) { setAuditError(true); return; }
      setAuditError(false);
      setAudit({ entries: (data || []).reverse(), count: count ?? (data || []).length });
    };
    const refresh = (event: Event) => { if ((event as CustomEvent).detail === orderId) void load(); };
    void load();
    const channel = supabase.channel(`retry-audit-${orderId}-${Math.random()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'admin_order_retry_audit', filter: `order_id=eq.${orderId}` }, () => void load())
      .subscribe();
    window.addEventListener('admin-order-retry-recorded', refresh);
    return () => { cancelled = true; window.removeEventListener('admin-order-retry-recorded', refresh); void supabase.removeChannel(channel); };
  }, [orderId, result?.status, result?.at]);
  if (!orderId) return null;
  if (auditError) return <p className="mt-2 text-xs text-red-600">{isSo ? 'Tirada dib u dirista lama soo qaadi karin' : 'Could not load resend count'}</p>;
  if (!audit) return <p className="mt-2 text-xs text-gray-400">{isSo ? 'Tirada dib u dirista: ...' : 'Resend count: ...'}</p>;
  const { entries, count } = audit;
  const fmt = (value: string) => new Date(value).toLocaleString('en-GB', {
    timeZone: 'Africa/Mogadishu', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  });
  return (
    <div className="mt-2 space-y-2">
      <div className="flex items-center justify-between rounded-lg bg-orange-50 dark:bg-orange-950/20 px-2.5 py-2 text-xs font-semibold text-orange-700 dark:text-orange-300"><span>{isSo ? 'Inta jeer dib loo diray' : 'Resend count'}</span><span>{count} {isSo ? 'jeer' : 'times'}</span></div>
      {count > entries.length && <p className="text-xs text-gray-500">{isSo ? '20-kii ugu dambeeyay' : 'Latest 20 attempts'}</p>}
      {entries.map((entry, i) => {
        const isLatest = i === entries.length - 1;
        const own = entry.result_status
          ? { status: entry.result_status, response: entry.result_response, at: entry.result_at }
          : isLatest ? result : null;
        return (
          <ResendCard key={entry.id}
            title={isSo ? `Dib u dir #${count - entries.length + i + 1}` : `Resend #${count - entries.length + i + 1}`}
            status={own?.status}>
            <InvoiceRow icon={Clock} label={isSo ? 'Waqtiga Dib u Dirka' : 'Resent at'} value={fmt(entry.requested_at)} color="text-orange-500" />
            <InvoiceRow icon={User} label={isSo ? 'Qofka Dib u Diray' : 'Resent by'} value={entry.requested_email || entry.requested_by} color="text-amber-600" />
            {entry.previous_status && <div className="text-xs text-gray-600 dark:text-gray-300">{isSo ? 'Natiijadii hore' : 'Previous result'}: {formatVerificationStatus(entry.previous_status)}{entry.previous_response ? ` · ${formatDeliveryMessage(entry.previous_response)}` : ''}</div>}
            {own?.status && (
              <div className="pt-1 border-t border-orange-200/70 dark:border-orange-800/70 space-y-0.5">
                <InvoiceRow icon={CheckCircle} label={isSo ? 'Natiijada Dib u Dirka' : 'Resend result'} value={formatVerificationStatus(own.status)} color="text-green-600" />
                {own.response && <p className="text-xs text-gray-700 dark:text-gray-300 italic">"{formatDeliveryMessage(own.response)}"</p>}
                {own.at && <InvoiceRow icon={Clock} label={isSo ? 'Waqtiga Natiijada' : 'Result at'} value={fmt(own.at)} color="text-orange-500" />}
              </div>
            )}
          </ResendCard>
        );
      })}
    </div>
  );
};

// ========== INVOICE ACCORDION CONTENT ==========
export const InvoiceAccordionContent = ({ rows, notes, id, actions, isSo, orderId, retryResult }: {
  rows: { icon: any; label: string; value: string; color: string }[];
  notes?: string | null;
  id: string;
  actions?: React.ReactNode;
  isSo: boolean;
  orderId?: string | null;
  retryResult?: { status?: string | null; response?: string | null; at?: string | null } | null;
}) => {
  const providerMessages = useProviderResponseMessages();
  const matched = matchProviderMessage(notes, providerMessages, isSo);
  return (
  <div className="border-t border-purple-200/50 dark:border-purple-900/30 bg-gradient-to-b from-purple-50/80 to-white dark:from-purple-950/20 dark:to-gray-800 animate-in slide-in-from-top-1 duration-150">
    <div className="px-3 py-3">
      <div className="text-center mb-2.5">
        <div className="text-[10px] text-purple-500 uppercase tracking-wider font-semibold">{isSo ? 'Faahfaahin' : 'Details'}</div>
        <div className="w-12 h-0.5 bg-purple-300/50 mx-auto mt-1 rounded-full" />
      </div>
      <div className="space-y-1">
        {rows.filter(Boolean).map((row, ri) => (
          <InvoiceRow key={ri} {...row} />
        ))}
      </div>
      {orderId && <OrderRetryAudit orderId={orderId} isSo={isSo} result={retryResult} />}
      {matched && (
        <div className="mt-2 p-2 bg-rose-50 dark:bg-rose-900/20 rounded-lg border border-rose-200 dark:border-rose-800">
          <div className="text-[10px] text-rose-600 font-medium mb-0.5">
            📡 {isSo ? 'Jawaabta Shirkadda' : 'Provider Response'} · {matched.providerName}
          </div>
          <p className="text-xs font-semibold text-rose-700 dark:text-rose-300">{formatDeliveryMessage(matched.text)}</p>
        </div>
      )}
      {notes && (
        <div className="mt-2 p-2 bg-yellow-50 dark:bg-yellow-900/20 rounded-lg border border-yellow-200 dark:border-yellow-800">
          <div className="text-[10px] text-yellow-600 font-medium mb-0.5">📝 {isSo ? 'Qoraalka' : 'Notes'}</div>
          <p className="text-xs text-yellow-700 dark:text-yellow-300 italic">{formatDeliveryMessage(notes)}</p>
        </div>
      )}
      {actions && <div className="flex flex-wrap items-center gap-2 mt-3 pt-2 border-t border-purple-100 dark:border-purple-900/30">{actions}</div>}
      <div className="text-[8px] text-gray-300 dark:text-gray-600 font-mono mt-2 text-center">ID: {id}</div>
    </div>
  </div>
  );
};

// ========== ACTION BUTTON ==========
export const ActionBtn = ({ onClick, icon: Icon, label, variant = 'default', disabled = false }: {
  onClick: () => void; icon: any; label: string;
  variant?: 'default' | 'danger' | 'success' | 'warning'; disabled?: boolean;
}) => {
  const colors = {
    default: 'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
    danger: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300',
    success: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
    warning: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-300',
  };
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-all active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed ${colors[variant]}`}>
      <Icon className="w-3 h-3" /> {label}
    </button>
  );
};

// ========== EMPTY STATE ==========
export const EmptyState = ({ message }: { message: string }) => (
  <div className="text-center py-12"><span className="text-4xl">📭</span><p className="text-gray-400 text-sm mt-2">{message}</p></div>
);

// ========== IMAGE UPLOADER ==========
export const ImageUploader = ({ value, onChange, bucket, label }: { value: string; onChange: (url: string) => void; bucket: string; label: string }) => {
  const [uploading, setUploading] = useState(false);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.type)) {
      toast.error('Fadlan dooro JPG, PNG, WEBP ama GIF.');
      e.target.value = '';
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast.error('Sawirku waa inuu ka yaraadaa 10MB.');
      e.target.value = '';
      return;
    }

    setUploading(true);
    try {
      const safeExt = (file.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '');
      const fileName = `${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${safeExt}`;
      const { error } = await supabase.storage.from(bucket).upload(fileName, file, {
        upsert: false,
        contentType: file.type,
        cacheControl: '3600',
      });
      if (error) throw error;

      // Public buckets may be disabled at workspace level. Banner storage is
      // private, so persist a long-lived signed URL for storefront display.
      const { data: signedData, error: signedError } = await supabase.storage
        .from(bucket)
        .createSignedUrl(fileName, 60 * 60 * 24 * 365 * 10);
      if (signedError) throw signedError;
      const finalUrl = signedData?.signedUrl;
      if (!finalUrl) throw new Error('Sawirka URL-kiisa lama helin');

      onChange(finalUrl);
      toast.success('Sawirka waa la geliyay!');
    } catch (err: any) {
      const msg = String(err?.message || 'Unknown error');
      if (/bucket.*not.*found|not found.*bucket/i.test(msg)) {
        toast.error('Storage bucket-ka lama helin. Fadlan deploy-garee Al-islaam storage migration-ka.');
      } else if (/row-level security|policy|permission|unauthorized|forbidden/i.test(msg)) {
        toast.error('Upload permission ma lihid. Dib u gal admin-ka kadib isku day.');
      } else {
        toast.error('Upload failed: ' + msg);
      }
    } finally {
      setUploading(false);
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="text-[11px] text-gray-500 font-medium">{label}</div>
      <div className="flex items-center gap-2">
        {value && <img src={value} alt="" className="w-12 h-12 rounded-lg object-cover shrink-0 border" />}
        <label className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-lg border-2 border-dashed cursor-pointer transition-all ${uploading ? 'border-gray-300 bg-gray-50' : 'border-green-300 bg-green-50/50 hover:bg-green-100/50 dark:border-green-700 dark:bg-green-950/20'}`}>
          {uploading ? <Loader2 className="w-4 h-4 animate-spin text-gray-400" /> : <Upload className="w-4 h-4 text-green-600" />}
          <span className="text-xs font-medium text-green-700 dark:text-green-400">{uploading ? 'Uploading...' : (value ? 'Change' : 'Upload from Gallery')}</span>
          <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" onChange={handleUpload} className="hidden" disabled={uploading} />
        </label>
      </div>
      <input value={value} onChange={e => onChange(e.target.value)} placeholder="Or paste URL..." className="w-full px-3 py-1.5 rounded-lg bg-gray-50 dark:bg-gray-700 border text-[11px] outline-none text-gray-500" />
    </div>
  );
};

// ========== ORDER ACTIONS HOOK ==========
export const useOrderActions = (
  setOrders: React.Dispatch<React.SetStateAction<any[]>>,
  isSo: boolean,
  onFailedOrdersChanged?: (ids: string[]) => void,
) => {
  const [pending, setPending] = useState<{ ids: string[]; type: 'cancelled' | 'approved'; failedOnly?: boolean; complete?: boolean } | null>(null);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [retryTarget, setRetryTarget] = useState<{ ids: string[]; phone: string; failedOnly?: boolean; order?: ResendableOrder; acknowledged?: boolean } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retryLock = useRef(false);

  const cancelOrder = (id: string) => { setReason(''); setPending({ ids: [id], type: 'cancelled' }); };
  const markDelivered = (id: string) => { setReason(''); setPending({ ids: [id], type: 'approved' }); };
  const openFailedAction = (ids: string[], type: 'cancelled' | 'approved', complete = false) => {
    const unique = [...new Set(ids)];
    if (!unique.length) return;
    setReason('');
    setPending({ ids: unique, type, failedOnly: true, complete });
  };
  const approveFailedOrders = (ids: string[]) => openFailedAction(ids, 'approved');
  // Dhamee keeps the existing manual-delivery (approved/non-financial) behavior.
  const completeFailedOrders = (ids: string[]) => openFailedAction(ids, 'approved', true);
  const cancelFailedOrders = (ids: string[]) => openFailedAction(ids, 'cancelled');

  const submitAction = async () => {
    if (!pending) return;
    if (!reason.trim()) { toast.error(isSo ? 'Fadlan sababta qor' : 'Please write a reason'); return; }
    setSaving(true);
    const { data: userData } = await supabase.auth.getUser();
    if (pending.failedOnly && !userData?.user) {
      setSaving(false);
      toast.error(isSo ? 'Fadlan dib u gal admin-ka' : 'Please sign in again');
      return;
    }
    const now = new Date().toISOString();
    const audit = {
      manual_action_note: reason.trim(),
      manual_action_at: now,
      manual_action_by: userData?.user?.id ?? null,
      manual_action_email: userData?.user?.email ?? null,
      manual_action_type: pending.type,
    };
    const changes = pending.type === 'cancelled'
      ? { status: 'cancelled', delivery_status: 'cancelled', ...audit }
      : { delivery_status: 'delivered', delivered_at: now, ...audit };
    const changed = new Set<string>();
    let firstError = '';
    for (const id of pending.ids) {
      const {data, error} = await (supabase as any).rpc('al_admin_resolve', {
        p_id: id, p_expected: pending.failedOnly ? 'failed' : 'pending',
        p_cancel: pending.type === 'cancelled', p_reason: reason.trim(),
      });
      if (data?.success) changed.add(id);
      else if (!firstError) firstError = error?.message || data?.message || '';
    }
    setSaving(false);
    setOrders(prev => prev.map(o => changed.has(o.id) ? { ...o, ...changes } : o));
    if (changed.size) {
      if (pending.failedOnly) onFailedOrdersChanged?.([...changed]);
      const message = pending.type === 'cancelled'
        ? (isSo ? `${changed.size} dalab waa la kanselay` : `${changed.size} order(s) cancelled`)
        : pending.complete
          ? (isSo ? `${changed.size} dalab waa la dhameystiray` : `${changed.size} order(s) marked delivered`)
          : (isSo ? `${changed.size} dalab waa la ansixiyay` : `${changed.size} order(s) approved`);
      toast.success(message);
    }
    if (changed.size < pending.ids.length) {
      const unchanged = pending.ids.length - changed.size;
      if (firstError) {
        toast.error(pending.ids.length === 1
          ? firstError
          : isSo ? `${unchanged} dalab lama bedelin: ${firstError}` : `${unchanged} order(s) not changed: ${firstError}`);
      } else {
        toast.warning(isSo ? 'Qaar lama bedelin; xaaladdooda ama fasaxooda ayaa is bedelay.' : 'Some orders were not changed; their status or permissions may have changed.');
      }
    }
    setPending(null);
  };

  const retryDelivery = (order: ResendableOrder) => {
    if (!canResendOrder(order) || !order.id) return;
    if (!order.updated_at) { toast.error(isSo ? 'Fadlan bogga cusbooneysii' : 'Refresh the page first'); return; }
    setRetryTarget({ ids: [order.id], phone: order.receiver_phone || '', order, acknowledged: false });
  };
  const retryFailedOrders = (ids: string[], phone?: string) => {
    const unique = [...new Set(ids)];
    if (!unique.length) return;
    setRetryTarget({ ids: unique, phone: phone || '', failedOnly: true });
  };

  const confirmRetry = async () => {
    if (!retryTarget || retryLock.current) return;
    const { ids, failedOnly, order, acknowledged } = retryTarget;
    if (order && resendNeedsExtraConfirmation(order.delivery_status) && !acknowledged) return;
    retryLock.current = true;
    setRetrying(true);
    const changed = new Set<string>();
    let firstError = '';
    try {
      const { data: userData } = await supabase.auth.getUser();
      if (!userData?.user) throw new Error(isSo ? 'Fadlan dib u gal admin-ka' : 'Please sign in again');
      const { data: rows, error } = await supabase.from('orders')
        .select('id, receiver_phone, status, delivery_status, updated_at').in('id', ids);
      if (error) throw error;
      for (const row of rows || []) {
        if (!canResendOrder(row) || (failedOnly && row.delivery_status !== 'failed') ||
            (order && (row.delivery_status !== order.delivery_status || !order.updated_at || row.updated_at !== order.updated_at))) {
          firstError ||= isSo ? 'Xaaladda dalabku way is beddeshay; bogga cusbooneysii' : 'Order changed; refresh the page';
          continue;
        }
        const phone = (ids.length === 1 && retryTarget.phone || row.receiver_phone || '').replace(/\D/g,'').replace(/^252(?=\d{9}$)/,'');
        const result = await (supabase as any).rpc('admin_confirmed_resend', {
          p_order_id: row.id, p_receiver_phone: phone,
          p_expected_status: row.delivery_status, p_expected_updated_at: row.updated_at,
        });
        if (result.data?.success && result.data.queue_id) changed.add(row.id);
        else firstError ||= result.error?.message || result.data?.message || '';
      }
    } catch (error) {
      firstError = error instanceof Error ? error.message : String(error);
    } finally {
      retryLock.current = false;
      setRetrying(false);
      setRetryTarget(null);
    }
    if (changed.size) {
      setOrders(prev => prev.map(o => changed.has(o.id) ? { ...o, delivery_status: 'pending', status: 'paid', delivered_at: null, updated_at: null } : o));
      if (failedOnly) onFailedOrdersChanged?.([...changed]);
      changed.forEach(id => window.dispatchEvent(new CustomEvent('admin-order-retry-recorded', { detail: id })));
      toast.success(isSo ? `${changed.size} dalab dib u diris ayaa loo gudbiyay` : `${changed.size} order(s) queued for resend`);
    }
    if (changed.size < ids.length) {
      const unchanged = ids.length - changed.size;
      if (firstError) toast.error(ids.length === 1 ? firstError : isSo ? `${unchanged} dalab lama bedelin: ${firstError}` : `${unchanged} order(s) not changed: ${firstError}`);
      else toast.warning(isSo ? 'Qaar lama bedelin; xaaladdooda ama fasaxooda ayaa is bedelay.' : 'Some orders were not changed; their status or permissions may have changed.');
    }
  };

  const dialog = pending ? (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3" onClick={() => !saving && setPending(null)}>
      <div className="w-full max-w-sm bg-white dark:bg-gray-900 rounded-2xl p-4 space-y-3" onClick={e => e.stopPropagation()}>
        <div className="font-bold text-sm text-gray-800 dark:text-white">
          {pending.type === 'cancelled'
            ? (isSo ? 'Sababta kansalka' : 'Cancellation reason')
            : pending.complete
              ? (isSo ? 'Sababta dhameystirka' : 'Completion reason')
              : (isSo ? 'Sababta ansixinta' : 'Approval reason')}
        </div>
        {pending.failedOnly && (
          <p className="text-sm text-gray-600 dark:text-gray-300">
            {pending.type === 'cancelled'
              ? (isSo ? `${pending.ids.length} dalab ayaa la kansalayaa, dibna looma dirayo.` : `${pending.ids.length} order(s) will be cancelled without resending.`)
              : (isSo
                ? `${pending.ids.length} dalab ayaa Delivered noqonaya, dib looma dirayo, dakhli iyo kharashna laguma xisaabinayo.`
                : `${pending.ids.length} order(s) will be marked delivered without resending or counting revenue or cost.`)}
          </p>
        )}
        <textarea
          value={reason}
          onChange={e => setReason(e.target.value)}
          rows={3}
          autoFocus
          placeholder={isSo ? 'Sababta halkan ku qor...' : 'Write the reason here...'}
          className="w-full text-sm rounded-lg border border-gray-200 dark:border-gray-700 bg-transparent p-2 outline-none focus:border-purple-400"
        />
        <div className="flex gap-2">
          <button disabled={saving} onClick={() => setPending(null)}
            className="flex-1 py-2 rounded-lg text-sm font-medium bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
            {isSo ? 'Jooji' : 'Cancel'}
          </button>
          <button disabled={saving} onClick={submitAction}
            className={`flex-1 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-60 ${pending.type === 'cancelled' ? 'bg-red-600' : 'bg-green-600'}`}>
            {saving ? '...' : pending.failedOnly
              ? pending.type === 'cancelled' ? (isSo ? 'Kansal' : 'Cancel orders') : pending.complete ? (isSo ? 'Dhamee' : 'Deliver') : 'Approve'
              : (isSo ? 'Xaqiiji' : 'Confirm')}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  const retryDialog = retryTarget ? (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3" onClick={() => !retrying && setRetryTarget(null)}>
      <div className="w-full max-w-sm bg-white dark:bg-gray-900 rounded-2xl p-4 space-y-3" onClick={e => e.stopPropagation()}>
        <div className="font-bold text-sm text-gray-800 dark:text-white">
          {isSo ? 'Dib u dir dalabka' : 'Resend order'}
        </div>
        <p className="text-sm text-gray-600 dark:text-gray-300">
          {retryTarget.failedOnly
            ? (isSo
              ? `Ma hubtaa inaad dib u dirayso ${retryTarget.ids.length} dalab oo la doortay?`
              : `Resend the ${retryTarget.ids.length} selected order(s)?`)
            : <>{isSo ? 'Ma hubtaa inaad dalabkan u dirayso' : 'Are you sure you want to resend this order to'}{' '}
              <span className="font-bold">{retryTarget.phone ? `+252${retryTarget.phone}` : ''}</span>?</>}
        </p>
        <p className="text-xs text-gray-500">{isSo ? 'Isla dalabkan ayaa dib loo dirayaa. Lacag cusub lagama qaadayo macmiilka.' : 'The same order is resent. No new customer payment is taken.'}</p>
        {retryTarget.order?.package_name && <p className="text-sm font-semibold">{retryTarget.order.package_name}</p>}
        {retryTarget.order && resendNeedsExtraConfirmation(retryTarget.order.delivery_status) && (
          <label className="flex gap-2 rounded-lg bg-amber-50 dark:bg-amber-950/30 p-3 text-xs text-amber-800 dark:text-amber-200">
            <input type="checkbox" checked={!!retryTarget.acknowledged} disabled={retrying} onChange={e => setRetryTarget({...retryTarget, acknowledged: e.target.checked})} />
            {isSo ? 'Waan xaqiijiyay natiijadii hore. Xirmadu mar labaad ayay gaari kartaa macmiilka, shirkaddana kharash kale ayaa ka bixi kara.' : 'I checked the previous result. Resending can deliver another bundle and incur another carrier cost.'}
          </label>
        )}
        {retryTarget.ids.length === 1 && retryTarget.phone !== undefined && (
          <input aria-label={isSo ? 'Qaataha' : 'Receiver'} type="tel" value={retryTarget.phone}
            disabled={retrying || (!!retryTarget.order && resendNeedsExtraConfirmation(retryTarget.order.delivery_status))} className="w-full p-2 border rounded-lg bg-transparent"
            onChange={e => setRetryTarget({...retryTarget, phone: e.target.value})} />
        )}
        <div className="flex gap-2">
          <button disabled={retrying} onClick={() => setRetryTarget(null)}
            className="flex-1 py-2 rounded-lg text-sm font-medium bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
            {isSo ? 'Maya' : 'No'}
          </button>
          <button disabled={retrying || (!!retryTarget.order && resendNeedsExtraConfirmation(retryTarget.order.delivery_status) && !retryTarget.acknowledged)} onClick={confirmRetry}
            className="flex-1 py-2 rounded-lg text-sm font-semibold text-white bg-amber-600 disabled:opacity-60">
            {retrying ? '...' : (isSo ? 'Haa, dir' : 'Yes, send')}
          </button>
        </div>
      </div>
    </div>
  ) : null;

  return {
    cancelOrder,
    retryDelivery,
    markDelivered,
    approveFailedOrders,
    completeFailedOrders,
    cancelFailedOrders,
    retryFailedOrders,
    dialog: (<>{dialog}{retryDialog}</>),
  };
};

// ========== PROVIDER FILTER ROW ==========
export const ProviderFilterRow = ({ providers, activeId, onSelect, activeColor = 'bg-purple-600', totalCount, allLabel = 'All', countFn }: {
  providers: any[];
  activeId: string;
  onSelect: (id: string) => void;
  activeColor?: string;
  totalCount: number;
  allLabel?: string;
  countFn: (provId: string) => number;
}) => (
  <div className="flex gap-1.5 overflow-x-auto pb-1 scrollbar-none">
    <button onClick={() => onSelect('all')}
      className={`flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 transition-all ${activeId === 'all' ? `${activeColor} text-white shadow-md` : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border'}`}>
      {allLabel} <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${activeId === 'all' ? 'bg-white/25' : 'bg-gray-100 dark:bg-gray-700'}`}>{totalCount}</span>
    </button>
    {providers.map(prov => {
      const count = countFn(prov.id);
      if (count === 0) return null;
      return (
        <button key={prov.id} onClick={() => onSelect(prov.id)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium whitespace-nowrap flex-shrink-0 transition-all ${activeId === prov.id ? `${activeColor} text-white shadow-md` : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border'}`}>
          {prov.provider_logo && <img src={prov.provider_logo} alt="" className="w-5 h-5 rounded-full object-cover" />}
          {prov.provider_name} <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold ${activeId === prov.id ? 'bg-white/25' : 'bg-gray-100 dark:bg-gray-700'}`}>{count}</span>
        </button>
      );
    })}
  </div>
);


export function OrderButtons({item, actions, isSo}: {
  item: ResendableOrder;
  actions: ReturnType<typeof useOrderActions>; isSo: boolean;
}) {
  const {id, status, delivery_status} = item;
  if (!id || !['paid','completed','payment_confirmed','failed'].includes(status || '')) return null;
  const failed = delivery_status === 'failed';
  const pending = delivery_status === 'pending';
  const resend = canResendOrder(item);
  return <>
    {resend && <ActionBtn onClick={() => actions.retryDelivery(item)} icon={RotateCcw} label={isSo ? 'Dib u Dir' : 'Resend'} variant="warning" />}
    {(failed || pending) && <ActionBtn onClick={() => failed ? actions.completeFailedOrders([id]) : actions.markDelivered(id)} icon={CheckCircle} label={isSo ? 'Dhamee' : 'Complete'} variant="success" />}
    {failed && <ActionBtn onClick={() => actions.approveFailedOrders([id])} icon={ShieldCheck} label="Approve" />}
    {(failed || pending) && <ActionBtn onClick={() => failed ? actions.cancelFailedOrders([id]) : actions.cancelOrder(id)} icon={XCircle} label={isSo ? 'Kansal' : 'Cancel'} variant="danger" />}
  </>;
}
