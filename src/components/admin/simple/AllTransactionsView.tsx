import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { ArrowLeft, RotateCcw, UserPlus } from 'lucide-react';
import UnmatchedPayments, { type UnmatchedAction } from '../UnmatchedPayments';
import { useRealtimeRefresh } from '@/hooks/useRealtimeRefresh';
import { loadReceiptLedger, mogadishuDate, receiptStatus, summarizeReceipts, type ReceiptPeriod, type ReceiptRow } from '@/lib/paymentReceiptLedger';
import { ActionBtn, StatCardsRow, FilterRow, SearchInput, InvoiceAccordionContent, LazyFallback, EmptyState, formatPhone, formatVerificationStatus, Package, DollarSign, CheckCircle, XCircle, Clock, Calendar, Phone, Hash, Code, CreditCard, ChevronDown } from './shared';

const statusColor = (s: string) => s === 'delivered' || s === 'matched' ? 'bg-green-100 text-green-700' :
  ['failed', 'timeout', 'blocked', 'error'].includes(s) ? 'bg-red-100 text-red-700' :
  ['pending', 'processing', 'queued', 'scheduled', 'verification_required'].includes(s) ? 'bg-yellow-100 text-yellow-700' :
  s === 'unmatched' ? 'bg-blue-100 text-blue-700' : 'bg-gray-200 text-gray-600';

const receiptTime = (date: string | null) => date ? new Date(date).toLocaleTimeString('en-US', {timeZone:'Africa/Mogadishu',hour:'2-digit',minute:'2-digit',hour12:true}) : '—';
const receiptDate = (date: string | null) => date ? new Date(date).toLocaleDateString('en-GB', {timeZone:'Africa/Mogadishu',day:'2-digit',month:'short',year:'2-digit'}) : '—';

export function AllTransactionsView({isSo}: {isSo: boolean}) {
  const [params] = useSearchParams();
  const initialPeriod = params.get('period');
  const [period, setPeriod] = useState<ReceiptPeriod>(initialPeriod === 'week' || initialPeriod === 'month' || initialPeriod === 'year' ? initialPeriod : 'today');
  const initialDate = params.get('date');
  const [selectedDate, setSelectedDate] = useState<string | undefined>(initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) && Number.isFinite(Date.parse(initialDate)) ? initialDate : undefined);
  const [rows, setRows] = useState<ReceiptRow[]>([]);
  const [loading,setLoading] = useState(true);
  const [statusFilter,setStatusFilter] = useState('all');
  const [searchQuery,setSearchQuery] = useState('');
  const [expandedId,setExpandedId] = useState<string|null>(null);
  const [unmatchedAction, setUnmatchedAction] = useState<UnmatchedAction | null>(null);
  const [orderAction,setOrderAction] = useState<{id:string;kind:'retry'|'complete';phone:string}|null>(null);
  const [actionReason,setActionReason] = useState('');
  const [actionBusy,setActionBusy] = useState(false);
  const actionLock = useRef(false);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    try {
      const data = await loadReceiptLedger(period, selectedDate, true);
      if (id === requestId.current) setRows(data);
    } catch {
      if (id === requestId.current) toast.error(isSo ? 'Xogta lacagaha lama soo qaadi karin' : 'Failed to load transactions');
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [period,selectedDate,isSo]);
  const loadRef = useRef(load);
  loadRef.current = load;
  useEffect(() => { setLoading(true); setRows([]); setExpandedId(null); void load(); return () => { requestId.current++; }; }, [load]);
  useRealtimeRefresh(['payment_receipts','orders','bank_transactions','waafipay_transactions','edahab_transactions'], () => { void loadRef.current(); }, 800, {notify:false});
  const submitOrderAction = async () => {
    if (!orderAction || actionLock.current) return;
    const phone = orderAction.phone.replace(/\D/g,'').replace(/^252(?=\d{9}$)/,'');
    if (orderAction.kind==='retry' && !/^\d{9}$/.test(phone)) { toast.error(isSo?'Lambar sax ah geli':'Enter a valid phone'); return; }
    if (orderAction.kind==='complete' && !actionReason.trim()) { toast.error(isSo?'Fadlan sababta qor':'Enter a reason'); return; }
    actionLock.current=true; setActionBusy(true);
    try {
      const retry=orderAction.kind==='retry';
      const {data,error}=await (supabase as any).rpc(retry?'admin_retry_existing_order':'admin_mark_order_delivered', retry ? {p_order_id:orderAction.id,p_receiver_phone:phone} : {p_order_id:orderAction.id,p_reason:actionReason.trim()});
      if(error || data?.success!==true || (retry && !data.queue_id)) throw new Error(error?.message||data?.message||(isSo?'Dalabka lama maareyn':'Action failed'));
      toast.success(retry?(isSo?'Isla dalabkii dib ayaa loo dirayaa':'Original delivery requeued'):(isSo?'Waa la ansixiyay':'Order approved'));
      setOrderAction(null);setActionReason('');void loadRef.current();
    } catch(e:any) {toast.error(e.message||'Error');}
    finally {actionLock.current=false;setActionBusy(false);}
  };
  const summary = summarizeReceipts(rows);
  const counts = summary.counts;
  const statuses = Array.from(new Set(['matched','delivered','failed','unmatched','blocked','pending','duplicate','cancelled', ...Object.keys(counts)]));
  const matches = rows.filter(r => (statusFilter === 'all' || receiptStatus(r) === statusFilter) &&
    (!searchQuery || [r.sender_phone,r.receiver_sim,r.paymentProvider,r.tx_id,r.order?.receiver_phone,r.order?.package_name,r.sms_body].some(s => s?.toLowerCase().includes(searchQuery.toLowerCase()))));
  const date = selectedDate || mogadishuDate();
  const navigateDate = (dir:number) => setSelectedDate(new Date(Date.parse(date+'T00:00:00Z')+dir*86400000).toISOString().slice(0,10));
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <button onClick={() => navigateDate(-1)} className="w-8 h-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center"><ArrowLeft className="w-4 h-4" /></button>
        <div className="flex-1 flex items-center gap-2 bg-white dark:bg-gray-800 rounded-lg px-3 py-2 border">
          <Calendar className="w-4 h-4 text-gray-400" />
          <input type="date" value={date} onChange={e => {if(e.target.value) setSelectedDate(e.target.value);}} className="flex-1 bg-transparent text-sm font-medium outline-none" />
        </div>
        <button onClick={() => navigateDate(1)} className="w-8 h-8 rounded-lg bg-primary text-primary-foreground flex items-center justify-center rotate-180"><ArrowLeft className="w-4 h-4" /></button>
        {(selectedDate || period !== 'today') && <button onClick={() => {setSelectedDate(undefined);setPeriod('today');}} className="text-xs px-2 py-1.5 bg-purple-600 text-white rounded-lg font-medium">{isSo?'Maanta':'Today'}</button>}
      </div>
      <div className="flex items-center gap-1.5 overflow-x-auto scrollbar-hide py-1">
        {(['today','week','month','year'] as const).map(p => <button key={p} onClick={() => {setPeriod(p);setSelectedDate(undefined);}} className={`px-3 py-1 text-xs font-medium rounded-full whitespace-nowrap shrink-0 transition-colors ${!selectedDate && period===p?'bg-primary text-primary-foreground shadow-sm':'bg-muted text-muted-foreground hover:bg-muted/80 border border-border'}`}>{({today:isSo?'Maanta':'Today',week:isSo?'Isbuucan':'Week',month:isSo?'Bisha':'Month',year:isSo?'Sanadka':'Year'})[p]}</button>)}
      </div>
      <StatCardsRow cards={[
        {label:isSo?'Wadarta':'Total',value:summary.total,icon:Package,color:'bg-purple-500'},
        {label:isSo?'La diray':'Delivered',value:counts.delivered||0,icon:CheckCircle,color:'bg-green-500'},
        {label:isSo?'Sugaya':'Pending',value:summary.pending,icon:Clock,color:'bg-yellow-500'},
        {label:isSo?'Guuldaraystay':'Failed',value:summary.failed,icon:XCircle,color:'bg-red-500'},
        {label:isSo?'Lacag soo gashay':'Received',value:`${summary.amount.toFixed(2)}`,icon:DollarSign,color:'bg-emerald-500'}
      ]} />
      <FilterRow filters={[{key:'all',label:isSo?'Dhammaan':'All',count:rows.length},...statuses.map(s=>({key:s,label:formatVerificationStatus(s),count:counts[s]||0}))]} activeKey={statusFilter} onSelect={setStatusFilter} />
      <SearchInput value={searchQuery} onChange={setSearchQuery} placeholder={isSo?'Raadi...':'Search...'} />
      {loading ? <LazyFallback /> : matches.length===0 ? <EmptyState message={isSo?'Wax transaction ah lama helin':'No transactions found'} /> : (
        <div className="space-y-2">{matches.map((r,idx)=>{
          const s=receiptStatus(r), expanded=expandedId===r.ledger_id;
          return <div key={r.ledger_id} className="bg-white dark:bg-gray-800 rounded-xl shadow-sm border border-purple-100/50 dark:border-purple-900/20 overflow-hidden">
            <button onClick={()=>setExpandedId(expanded?null:r.ledger_id)} className="w-full px-3 py-2.5 flex items-center justify-between text-left active:bg-purple-50/50 dark:active:bg-purple-950/20">
              <div className="flex items-center gap-2 min-w-0 flex-1">
                <span className="text-[10px] font-bold text-purple-400 w-5">#{idx+1}</span>
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-sm text-gray-800 dark:text-white truncate">{formatPhone(r.sender_phone||'')||'—'}</div>
                  <div className="text-[11px] text-gray-400">{receiptTime(r.created_at)} · {r.receiver_sim||'—'}</div>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="font-bold text-sm">${Number(r.amount).toFixed(2)}</span>
                <span className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${statusColor(s)}`}>{formatVerificationStatus(s)}</span>
                <ChevronDown className={`w-4 h-4 text-gray-400 transition-transform ${expanded?'rotate-180':''}`} />
              </div>
            </button>
            {expanded && <InvoiceAccordionContent isSo={isSo} id={r.id} notes={r.admin_notes} rows={[
              {icon:Phone,label:isSo?'Diraha':'Sender',value:r.sender_phone||'—',color:'text-orange-500'},
              {icon:DollarSign,label:isSo?'Lacagta':'Amount',value:`$${Number(r.amount).toFixed(2)}`,color:'text-emerald-500'},
              {icon:Calendar,label:isSo?'Taariikhda':'Date',value:receiptDate(r.created_at)+' '+receiptTime(r.created_at),color:'text-teal-500'},
              {icon:CreditCard,label:'SIM',value:r.receiver_sim||'—',color:'text-indigo-500'},
              {icon:CreditCard,label:isSo?'Shirkadda lacagta':'Payment provider',value:r.paymentProvider||'—',color:'text-indigo-500'},
              {icon:CheckCircle,label:'Payment',value:r.status||'pending',color:'text-purple-500'},
              ...(r.order?.accounting_excluded?[{icon:CheckCircle,label:'Approved',value:isSo?'Xisaabta laguma darin':'Excluded from accounting',color:'text-green-500'}]:[]),
              ...(r.order?[{icon:Package,label:'Package',value:r.order.package_name||'—',color:'text-purple-500'},{icon:Phone,label:isSo?'Qaataha':'Receiver',value:r.order.receiver_phone||'—',color:'text-green-500'},{icon:CreditCard,label:isSo?'Shirkadda':'Provider',value:r.order.provider?.provider_name||'—',color:'text-indigo-500'},{icon:CheckCircle,label:'Delivery',value:r.order.delivery_status||'—',color:'text-green-500'}]:[]),
              ...(r.order?.manual_action_type === 'approved' ? [
                {icon:Clock,label:isSo?'Waqtiga ansixinta':'Approved at',value:r.order.manual_action_at ? receiptDate(r.order.manual_action_at)+' '+new Date(r.order.manual_action_at).toLocaleTimeString('en-US',{timeZone:'Africa/Mogadishu',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:true}) : '—',color:'text-green-500'},
                {icon:Phone,label:isSo?'Qofka ansixiyey':'Approved by',value:r.order.manual_action_email||'—',color:'text-purple-500'},
                {icon:Code,label:isSo?'Sababta ansixinta':'Approval reason',value:r.order.manual_action_note||'—',color:'text-amber-600'}
              ] : []),
              {icon:Hash,label:'TX ID',value:r.tx_id||'—',color:'text-gray-500'},
              {icon:Code,label:'SMS',value:r.sms_body||'—',color:'text-cyan-500'}
            ]} actions={r.source_kind === 'receipt' && r.status === 'unmatched' && !r.order ? <div className="flex flex-wrap gap-2 w-full">
              <ActionBtn icon={RotateCcw} label={isSo?'Dib u Dir':'Resend'} variant="warning" onClick={() => setUnmatchedAction({payment:r,kind:'retry',nonce:Date.now()})} />
              <ActionBtn icon={CheckCircle} label={isSo?'Dhamee':'Complete'} variant="success" onClick={() => setUnmatchedAction({payment:r,kind:'approve',nonce:Date.now()})} />
              <ActionBtn icon={UserPlus} label={isSo?'Diiwaangeli':'Register'} variant="warning" onClick={() => setUnmatchedAction({payment:r,kind:'register',nonce:Date.now()})} />
              <ActionBtn icon={CheckCircle} label="Approved" variant="success" onClick={() => setUnmatchedAction({payment:r,kind:'approve_excluded',nonce:Date.now()})} />
            </div> : r.order?.id && r.order.delivery_status === 'failed' && r.order.status !== 'cancelled' && r.order.status !== 'pending_payment' ? <>
              <ActionBtn icon={RotateCcw} label={isSo?'Dib u Dir':'Resend'} variant="warning" onClick={() => setOrderAction({id:r.order!.id!,kind:'retry',phone:r.order?.receiver_phone||''})} />
              <ActionBtn icon={CheckCircle} label={isSo?'Dhamee':'Complete'} variant="success" onClick={() => {setActionReason('');setOrderAction({id:r.order!.id!,kind:'complete',phone:r.order?.receiver_phone||''});}} />
            </> : undefined}/>}
          </div>;
        })}</div>
      )}
      {orderAction && <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-3" onClick={()=>!actionBusy&&setOrderAction(null)}>
        <div className="w-full max-w-sm bg-white dark:bg-gray-900 rounded-2xl p-4 space-y-3" onClick={e=>e.stopPropagation()}>
          <div className="font-bold text-sm">{orderAction.kind==='retry'?(isSo?'Dib u dir dalabka':'Resend order'):(isSo?'Sababta ansixinta':'Approval reason')}</div>
          {orderAction.kind==='retry' ? <><label className="text-xs font-medium">{isSo?'Lambarka qaataha':'Receiver phone'}</label><input className="w-full text-sm rounded-lg border bg-transparent p-2" type="tel" value={orderAction.phone} disabled={actionBusy} onChange={e=>setOrderAction({...orderAction,phone:e.target.value})}/><p className="text-xs text-muted-foreground">{isSo?'Isla dalabkii ayaa dib loo dirayaa.':'The original delivery will be retried.'}</p></> : <textarea className="w-full text-sm rounded-lg border bg-transparent p-2" rows={3} value={actionReason} disabled={actionBusy} onChange={e=>setActionReason(e.target.value)} placeholder={isSo?'Sababta halkan ku qor...':'Write the reason...'}/>}
          <div className="flex gap-2"><button disabled={actionBusy} className="flex-1 py-2 rounded-lg text-sm bg-gray-100 dark:bg-gray-800" onClick={()=>setOrderAction(null)}>{isSo?'Jooji':'Cancel'}</button><button disabled={actionBusy} className={`flex-1 py-2 rounded-lg text-sm font-semibold text-white disabled:opacity-60 ${orderAction.kind==='retry'?'bg-amber-600':'bg-green-600'}`} onClick={submitOrderAction}>{actionBusy?'...':orderAction.kind==='retry'?(isSo?'Haa, dir':'Yes, send'):(isSo?'Xaqiiji':'Confirm')}</button></div>
        </div>
      </div>}
      <UnmatchedPayments embedded action={unmatchedAction} onChanged={() => {setUnmatchedAction(null); void loadRef.current();}} />
    </div>
  );
}
