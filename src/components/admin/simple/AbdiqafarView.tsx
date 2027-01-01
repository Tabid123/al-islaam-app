import { OrderButtons, useOrderActions, OrderRetryAudit, OrderSourceBadge, OrderSourceFilters } from './shared';
import { classifyOrderSource, orderSourceLabels, type OrderSource, type OrderSourceFilter } from '@/lib/orderSource';
// @ts-nocheck
import { useState, useEffect, useCallback, useMemo } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { LazyFallback, EmptyState, SearchInput, formatPhone, formatDate, formatTime, formatVerificationStatus, formatDeliveryMessage, formatOrderDeliveryStatus } from './shared';
import { CheckCircle, ChevronDown, CalendarIcon } from 'lucide-react';
import { toast } from 'sonner';
import { format } from 'date-fns';
import { Calendar } from '@/components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { calculateAlIslaamProfit, hasUssdFlowDelivery, isUssdFlowCode, isNonFinancialOrder } from '@/lib/profit';
import { isManuallyApproved, formatApprovalTime } from '@/lib/orderApproval';
import { isFailedDeliveryStatus, isPendingDeliveryStatus } from '@/lib/paymentReceiptLedger';
import type { DateRange } from 'react-day-picker';
interface DeliveryQueueItem {
  id: string;
  order_id: string;
  ussd_code: string;
  provider_response: string | null;
  sim_slot: number | null;
  android_device_id: string | null;
  status: string;
  created_at: string;
  provider_name?: string;
  receiver_phone?: string;
  package_code?: string | null;
  pin_code?: string | null;
}

interface OrderDetail {
  id: string;
  sender_phone: string;
  receiver_phone: string;
  customer_phone: string;
  package_name: string;
  data_amount: string;
  selling_price: number;
  cost_price: number;
  status: string;
  delivery_status: string;
  delivery_notes: string | null;
  manual_action_type?: string | null;
  manual_action_at?: string | null;
  manual_action_email?: string | null;
  manual_action_note?: string | null;
  created_at: string;
  delivered_at: string | null;
  updated_at?: string | null;
  provider_id: string;
  package_id?: string | null;
  payment_source?: string | null;
  provider_name?: string;
  evoucher_rate?: number;
  is_flow?: boolean;
  deliveries: DeliveryQueueItem[];
  device_name?: string;
  sim_number?: string | null;
  source: OrderSource;
}

const DetailRow = ({ label, value, bold }: { label: string; value: string; bold?: boolean }) => (
  <div className="flex items-start justify-between py-2 border-b border-gray-100 dark:border-gray-700 last:border-0">
    <span className="text-[11px] font-bold text-gray-600 dark:text-gray-400 min-w-[100px]">{label}</span>
    <span className={`text-[11px] text-right flex-1 ml-2 ${bold ? 'font-bold text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-300'}`}>{value}</span>
  </div>
);

const StatusBadge = ({ status, approved = false }: { status: string; approved?: boolean }) => {
  const colors = approved ? 'bg-purple-600 text-white' : status === 'delivered' ? 'bg-green-500 text-white' :
    isFailedDeliveryStatus(status) ? 'bg-red-500 text-white' :
    status === 'pending' ? 'bg-yellow-400 text-yellow-900' :
    status === 'processing' ? 'bg-blue-500 text-white' : 'bg-gray-400 text-white';
  const label = approved ? 'Approved' : formatOrderDeliveryStatus(status);
  return <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${colors}`}>{label}</span>;
};

// Compute Mogadishu-midnight range for a given period or custom date.
function computeRange(period: 'today' | 'week' | 'month' | 'year', range?: DateRange): { startISO: string; endISO: string } {
  const MOG_OFFSET = 3;
  if (range?.from) {
    const f = range.from;
    const t = range.to || range.from;
    const start = new Date(Date.UTC(f.getFullYear(), f.getMonth(), f.getDate(), -MOG_OFFSET));
    const end = new Date(Date.UTC(t.getFullYear(), t.getMonth(), t.getDate() + 1, -MOG_OFFSET));
    return { startISO: start.toISOString(), endISO: end.toISOString() };
  }
  const now = new Date();
  const mogNow = new Date(now.getTime() + MOG_OFFSET * 3600 * 1000);
  const my = mogNow.getUTCFullYear(), mm = mogNow.getUTCMonth(), md = mogNow.getUTCDate();
  let start = new Date(Date.UTC(my, mm, md, -MOG_OFFSET));
  const end = new Date(now.getTime() + 60 * 1000);
  if (period === 'week') start = new Date(start.getTime() - 6 * 86400000);
  else if (period === 'month') start = new Date(Date.UTC(my, mm, 1, -MOG_OFFSET));
  else if (period === 'year') start = new Date(Date.UTC(my, 0, 1, -MOG_OFFSET));
  return { startISO: start.toISOString(), endISO: end.toISOString() };
}

export const AbdiqafarView = ({ isSo }: { isSo: boolean }) => {
  const [orders, setOrders] = useState<OrderDetail[]>([]);
  const actions = useOrderActions(setOrders, isSo);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'pending' | 'delivered' | 'failed'>('all');
  const [sourceFilter, setSourceFilter] = useState<OrderSourceFilter>('all');
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | 'year'>('today');
  const [dateRange, setDateRange] = useState<DateRange | undefined>(undefined);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const { startISO, endISO } = useMemo(() => computeRange(period, dateRange), [period, dateRange]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const [ordersRes, deliveryRes, providersRes, devicesRes, packagesRes] = await Promise.all([
        supabase.from('orders').select('*')
          .gte('created_at', startISO).lt('created_at', endISO)
          .order('created_at', { ascending: false }).limit(500),
        supabase.from('delivery_queue')
          .select('id, order_id, ussd_code, provider_response, error_message, sim_slot, android_device_id, status, attempts, created_at, completed_at, dispatched_at, last_attempt_at, provider_name, receiver_phone, package_code, pin_code')
          .gte('created_at', startISO).lt('created_at', endISO),
        supabase.from('providers_config').select('id, provider_name, evoucher_rate').eq('is_active', true).order('display_order'),
        supabase.from('android_devices').select('device_id, device_name, sim_number, sim2_number'),
        supabase.from('data_packages_config').select('id, provider_id, category_id, package_name, data_amount, selling_price, cost_price, ussd_code, sim_password, menu1, menu2, somlink_bundle_id, is_discovery_root, is_active').eq('is_active', true).order('display_order').limit(500),
      ]);

      const deliveries = (deliveryRes.data || []) as DeliveryQueueItem[];
      const providers = providersRes.data || [];
      const devices = devicesRes.data || [];
      const allPackages = packagesRes.data || [];
      const packageById = new Map(allPackages.map((pkg: any) => [pkg.id, pkg]));

      const enriched: OrderDetail[] = (ordersRes.data || []).map(o => {
        const orderDeliveries = deliveries.filter(d => d.order_id === o.id);
        const firstDq = orderDeliveries[0];
        const prov = providers.find(p => p.id === o.provider_id);
        const dev = firstDq ? devices.find(d => d.device_id === firstDq.android_device_id) : null;
        const source = classifyOrderSource(o.payment_source);
        const pkg = packageById.get(o.package_id);
        const storedCost = Number(o.cost_price || 0);
        const effectiveCost = storedCost > 0 ? storedCost : Number(pkg?.cost_price || 0);
        const isFlow = Boolean((o as any).discovery_root_id) ||
          Boolean(pkg?.is_discovery_root) ||
          hasUssdFlowDelivery(orderDeliveries) ||
          isUssdFlowCode(pkg?.ussd_code);
        return {
          ...o,
          sender_phone: o.sender_phone ?? "", data_amount: o.data_amount ?? "",
          delivery_status: o.delivery_status ?? "", provider_id: o.provider_id ?? "",
          cost_price: effectiveCost,
          provider_name: prov?.provider_name || 'Unknown',
          evoucher_rate: Number(prov?.evoucher_rate || 0),
          is_flow: isFlow,
          deliveries: orderDeliveries,
          device_name: dev?.device_name,
          sim_number: firstDq?.sim_slot === 2 ? dev?.sim2_number : dev?.sim_number,
          source,
        };
      });

      setOrders(enriched);
    } catch (err) {
      console.error('Abdiqafar load error:', err);
    } finally {
      setLoading(false);
    }
  }, [startISO, endISO]);

  useEffect(() => { loadOrders(); }, [loadOrders]);
  useRealtimeRefresh(['orders', 'delivery_queue'], loadOrders, 800, { notify: true, lang: isSo ? 'so' : 'en' });

  const filtered = orders.filter(o => {
    if (sourceFilter !== 'all' && o.source !== sourceFilter) return false;
    if (filter === 'pending') return isPendingDeliveryStatus(o.delivery_status);
    if (filter === 'delivered') return o.delivery_status === 'delivered';
    if (filter === 'failed') return isFailedDeliveryStatus(o.delivery_status);
    return true;
  }).filter(o => !search ||
    o.receiver_phone?.includes(search) ||
    o.sender_phone?.includes(search) ||
    o.customer_phone?.includes(search) ||
    o.package_name?.toLowerCase().includes(search.toLowerCase())
  );

  const pendingCount = orders.filter(o => isPendingDeliveryStatus(o.delivery_status)).length;
  const deliveredCount = orders.filter(o => o.delivery_status === 'delivered').length;
  const failedCount = orders.filter(o => isFailedDeliveryStatus(o.delivery_status)).length;

  const rangeLabel = dateRange?.from
    ? (dateRange.to && dateRange.to.getTime() !== dateRange.from.getTime()
        ? `${format(dateRange.from, 'dd/MM/yy')} → ${format(dateRange.to, 'dd/MM/yy')}`
        : format(dateRange.from, 'dd/MM/yy'))
    : null;
  const periodLabel = rangeLabel ||
    (period === 'today' ? (isSo ? 'Maanta' : 'Today') :
    period === 'week' ? (isSo ? 'Isbuucan' : 'Week') :
    period === 'month' ? (isSo ? 'Bishan' : 'Month') : (isSo ? 'Sanadkan' : 'Year'));

  return (
    <div className="space-y-3">
      {/* Period / Date picker */}
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide py-1">
        {(['today', 'week', 'month', 'year'] as const).map(p => (
          <button key={p}
            onClick={() => { setPeriod(p); setDateRange(undefined); }}
            className={`px-3 py-1 text-[11px] font-medium rounded-full whitespace-nowrap shrink-0 ${
              period === p && !dateRange ? 'bg-blue-500 text-white' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700'
            }`}>
            {p === 'today' ? (isSo ? 'Maanta' : 'Today') : p === 'week' ? (isSo ? 'Isbuucan' : 'Week') : p === 'month' ? (isSo ? 'Bishan' : 'Month') : (isSo ? 'Sanadkan' : 'Year')}
          </button>
        ))}
        <Popover>
          <PopoverTrigger asChild>
            <button className={`px-3 py-1 text-[11px] font-medium rounded-full flex items-center gap-1 shrink-0 ${
              dateRange ? 'bg-blue-500 text-white' : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-gray-700'
            }`}>
              <CalendarIcon className="w-3 h-3" />
              {rangeLabel || '📅'}
            </button>
          </PopoverTrigger>
          <PopoverContent className="w-auto p-0" align="start">
            <Calendar mode="range" selected={dateRange}
              onSelect={(r) => setDateRange(r)}
              numberOfMonths={1}
              disabled={(d) => d > new Date()}
              initialFocus
              className={cn('p-3 pointer-events-auto')} />
            {dateRange && (
              <div className="p-2 border-t flex justify-end">
                <button onClick={() => setDateRange(undefined)} className="text-[11px] text-blue-600 font-medium">
                  {isSo ? 'Tirtir' : 'Clear'}
                </button>
              </div>
            )}
          </PopoverContent>
        </Popover>
      </div>

      {/* Summary cards */}
      <div className="grid grid-cols-4 gap-2">
        <button onClick={() => setFilter('all')} className={`p-2 rounded-lg text-center text-[10px] font-bold border ${filter === 'all' ? 'bg-blue-500 text-white border-blue-500' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700'}`}>
          <div className="text-lg">{orders.length}</div>
          {isSo ? 'Wadarta' : 'All'}
        </button>
        <button onClick={() => setFilter('pending')} className={`p-2 rounded-lg text-center text-[10px] font-bold border ${filter === 'pending' ? 'bg-yellow-500 text-white border-yellow-500' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700'}`}>
          <div className="text-lg">{pendingCount}</div>
          {isSo ? 'Sugaya' : 'Pending'}
        </button>
        <button onClick={() => setFilter('delivered')} className={`p-2 rounded-lg text-center text-[10px] font-bold border ${filter === 'delivered' ? 'bg-green-500 text-white border-green-500' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700'}`}>
          <div className="text-lg">{deliveredCount}</div>
          {isSo ? 'Guul' : 'Done'}
        </button>
        <button onClick={() => setFilter('failed')} className={`p-2 rounded-lg text-center text-[10px] font-bold border ${filter === 'failed' ? 'bg-red-500 text-white border-red-500' : 'bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700'}`}>
          <div className="text-lg">{failedCount}</div>
          {isSo ? 'Fashil' : 'Failed'}
        </button>
      </div>

      <OrderSourceFilters value={sourceFilter} onChange={setSourceFilter} isSo={isSo} />

      <SearchInput value={search} onChange={setSearch} placeholder={isSo ? 'Raadi lambarka...' : 'Search phone...'} />

      {loading ? <LazyFallback /> : filtered.length === 0 ? <EmptyState message={isSo ? 'Wax dalab ah lama helin' : 'No orders found'} /> : (
        <div className="space-y-3">
          <div className="bg-blue-500 text-white px-3 py-2 rounded-t-lg grid grid-cols-3 text-[10px] font-bold">
            <span>Sender</span>
            <span className="text-center">Recharge</span>
            <span className="text-right">Price</span>
          </div>

          {filtered.map((order) => {
            const profit = isNonFinancialOrder(order) ? 0 : calculateAlIslaamProfit(
              Number(order.selling_price || 0),
              Number(order.cost_price || 0),
              Number(order.evoucher_rate || 0),
              Boolean(order.is_flow),
            );
            const displayStatus = order.delivery_status || order.status;
            const approved = isManuallyApproved(order);
            const isExpanded = expandedId === order.id;

            return (
              <div key={order.id} className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 overflow-hidden">
                <button
                  onClick={() => setExpandedId(isExpanded ? null : order.id)}
                  className="w-full grid grid-cols-3 items-center px-3 py-2.5 text-left active:bg-gray-50 dark:active:bg-gray-750"
                >
                  <div className="flex items-center gap-1">
                    <span className={`w-2 h-2 rounded-full flex-shrink-0 ${displayStatus === 'delivered' ? 'bg-green-500' : isFailedDeliveryStatus(displayStatus) ? 'bg-red-500' : 'bg-yellow-400'}`} />
                    <div className="min-w-0 flex flex-col items-start gap-0.5"><span className="text-[11px] font-medium text-gray-800 dark:text-white truncate">{formatPhone(order.sender_phone || order.customer_phone)}</span>
                    <OrderSourceBadge source={order.source} /></div>
                  </div>
                  <span className="text-[11px] text-center font-medium text-gray-800 dark:text-white">{formatPhone(order.receiver_phone)}</span>
                  <div className="flex items-center justify-end gap-1">
                    <div className="flex min-w-0 flex-col items-end gap-0.5">
                      <span className="text-[11px] font-bold text-blue-600 dark:text-blue-400">${Number(order.selling_price).toFixed(2)}</span>
                      <span className={`text-[9px] font-bold ${approved ? 'text-purple-700 dark:text-purple-300' : displayStatus === 'delivered' ? 'text-green-600 dark:text-green-400' : isFailedDeliveryStatus(displayStatus) ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>{approved ? 'Approved' : formatOrderDeliveryStatus(displayStatus)}</span>
                    </div>
                    <ChevronDown className={`w-3.5 h-3.5 text-gray-400 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                  </div>
                </button>

                {isExpanded && (
                  <>
                    <div className="px-3 border-t border-gray-100 dark:border-gray-700">
                      <DetailRow label="Source" value={orderSourceLabels[order.source]} />
                      <DetailRow label="Business" value={order.provider_name || 'N/A'} />
                      {order.sim_number && <DetailRow label="AccNo" value={`SIM_${order.sim_number}`} />}
                      <DetailRow label="Data" value={`$${Number(order.cost_price || 0).toFixed(2)}`} />
                      <DetailRow label="Network" value={order.package_name} bold />
                      <DetailRow label="Profit" value={`$${profit < 0.01 && profit > 0 ? profit.toFixed(3) : profit.toFixed(2)}`} bold />
                      {order.device_name && <DetailRow label="Device" value={order.device_name} />}
                      {order.sim_number && <DetailRow label="SimNO" value={order.sim_number} />}
                      <div className="flex items-start justify-between py-2 border-b border-gray-100 dark:border-gray-700">
                        <span className="text-[11px] font-bold text-gray-600 dark:text-gray-400">Status</span>
                        <StatusBadge status={displayStatus} approved={approved} />
                      </div>
                      <DetailRow label="Process Time" value={order.delivered_at ? `${formatTime(order.delivered_at)} ${formatDate(order.delivered_at)}` : '—'} />
                      {approved && (
                        <div className="my-2 px-2.5 rounded-lg border border-purple-200 bg-purple-50 dark:bg-purple-950/30 dark:border-purple-800">
                          <DetailRow label={isSo ? 'Waqtiga ansixinta' : 'Approved at'} value={formatApprovalTime(order.manual_action_at)} />
                          <DetailRow label={isSo ? 'Qofka ansixiyey' : 'Approved by'} value={order.manual_action_email || '—'} />
                          <DetailRow label={isSo ? 'Sababta ansixinta' : 'Approval reason'} value={order.manual_action_note || '—'} />
                        </div>
                      )}

                      {order.deliveries.length > 0 && (
                        <div className="py-2 border-b border-gray-100 dark:border-gray-700">
                          <span className="text-[11px] font-bold text-gray-600 dark:text-gray-400">
                            📩 SMS ({order.deliveries.length}){approved ? (isSo ? ' · Isku dayadii hore' : ' · Delivery attempts') : ''}
                          </span>
                          <div className="space-y-1.5 mt-1">
                            {order.deliveries.map((dq) => (
                              <div key={dq.id} className={`p-2 rounded border text-[10px] whitespace-pre-wrap ${
                                dq.status === 'completed' ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-800 text-gray-700 dark:text-gray-300' :
                                dq.status === 'failed' || dq.status === 'timeout' ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-gray-700 dark:text-gray-300' :
                                'bg-yellow-50 dark:bg-yellow-900/20 border-yellow-200 dark:border-yellow-800 text-gray-700 dark:text-gray-300'
                              }`}>
                                <div className="flex justify-between items-center mb-1">
                                  <span className="font-bold text-gray-500">USSD: {dq.ussd_code}</span>
                                  <span className={`px-1.5 py-0.5 rounded text-[8px] font-bold ${
                                    dq.status === 'completed' ? 'bg-green-500 text-white' :
                                    dq.status === 'failed' || dq.status === 'timeout' ? 'bg-red-500 text-white' :
                                    'bg-yellow-400 text-yellow-900'
                                  }`}>{formatVerificationStatus(dq.status)}</span>
                                </div>
                                {dq.provider_response ? (
                                  <span>"{formatDeliveryMessage(dq.provider_response)}"</span>
                                ) : (
                                  <span className="italic text-gray-400">{dq.status === 'verification_required' ? 'Shirkadda wax jawaab ah lagama helin. Hubi in xirmadu gaartay macaamiilka.' : 'Jawaab lama helin'}</span>
                                )}
                              </div>
                            ))}
                          </div>
                        </div>
                      )}

                      {order.delivery_notes && <DetailRow label={approved ? (isSo ? 'Ciladdii hore' : 'Original delivery note') : (isSo ? 'Sababta' : 'Notes')} value={order.delivery_notes} />}
                      <OrderRetryAudit orderId={order.id} isSo={isSo} result={(() => {
                        const latest = [...order.deliveries].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
                        return latest ? {
                          status: latest.status,
                          response: latest.provider_response || latest.error_message,
                          at: latest.completed_at || latest.last_attempt_at || latest.dispatched_at,
                        } : { status: order.delivery_status, response: order.delivery_notes, at: order.delivered_at };
                      })()} />
                      <DetailRow label="Create Time" value={`${formatTime(order.created_at)} ${formatDate(order.created_at)}`} />
                      <DetailRow label="ID" value={order.id.slice(0, 8)} />
                    </div>

                    <div className="px-3 py-2 border-t border-gray-100 dark:border-gray-700 flex flex-wrap gap-2">
                      <OrderButtons item={order} actions={actions} isSo={isSo} />
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {actions.dialog}
    </div>
  );
};
