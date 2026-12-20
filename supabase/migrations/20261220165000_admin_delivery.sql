create policy "Admin inserts category images" on storage.objects for insert to authenticated
with check (bucket_id='provider-logos' and (select public.is_admin()));
create policy "Admin signs category images" on storage.objects for select to authenticated
using (bucket_id='provider-logos' and (select public.is_admin()));

-- Keep the original category for delivery instruction lookup.
alter table public.data_packages_config add column display_category_id uuid references public.package_categories(id) on delete set null;
CREATE OR REPLACE FUNCTION public.get_public_packages(p_provider_id uuid DEFAULT NULL, p_category_id uuid DEFAULT NULL)
RETURNS TABLE (
  id uuid, package_name text, data_amount text, validity_days text, selling_price numeric,
  connection_type_label text, category_id uuid, provider_id uuid, display_order integer,
  phone_prefix text, is_ussd_only boolean, is_discovery_root boolean, is_active boolean
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT d.id, d.package_name, d.data_amount, d.validity_days, d.selling_price,
         d.connection_type_label, coalesce(d.display_category_id,d.category_id), d.provider_id, d.display_order,
         d.phone_prefix, d.is_ussd_only, d.is_discovery_root, d.is_active
  FROM public.data_packages_config d
  WHERE d.is_active
    AND (p_provider_id IS NULL OR d.provider_id = p_provider_id)
    AND (p_category_id IS NULL OR coalesce(d.display_category_id,d.category_id) = p_category_id)
  ORDER BY d.display_order ASC
$$;
CREATE OR REPLACE VIEW public.admin_payment_ledger WITH (security_invoker=true,security_barrier=true) AS
WITH api AS (
 SELECT 'waafipay'::text source_kind,w.id,w.order_id,w.amount,w.payer_phone,coalesce(w.approved_at,w.created_at) created_at,
        CASE WHEN nullif(w.waafi_transaction_id,'') IS NOT NULL THEN 'waafipay:'||w.waafi_transaction_id ELSE 'waafipay-row:'||w.id::text END tx_id,
        w.payment_provider_id,'WaafiPay'::text payment_provider
 FROM public.waafipay_transactions w WHERE w.status='approved' AND w.amount>0
 UNION ALL
 SELECT 'edahab_api',e.id,e.order_id,e.amount,e.payer_phone,coalesce(e.approved_at,e.created_at),
        CASE WHEN nullif(e.transaction_id,'') IS NOT NULL THEN 'edahab:'||e.transaction_id ELSE 'edahab-row:'||e.id::text END,
        e.payment_provider_id,'eDahab API'
 FROM public.edahab_transactions e WHERE e.status='approved' AND e.amount>0
), ledger AS (
 SELECT 'receipt'::text source_kind,r.id,r.tx_id,r.status,r.amount,r.sender_phone,r.receiver_sim,r.created_at,r.sms_body,r.admin_notes,r.matching_strategy,r.matched_order_id order_id,
        NULL::text payment_provider
 FROM public.payment_receipts r
 UNION ALL
 SELECT a.source_kind,a.id,a.tx_id,CASE WHEN a.order_id IS NULL THEN 'pending' ELSE 'matched' END,a.amount,a.payer_phone,NULL::text,a.created_at,NULL::text,NULL::text,NULL::text,a.order_id,a.payment_provider
 FROM api a
 WHERE NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.status IS DISTINCT FROM 'duplicate' AND (r.tx_id=a.tx_id OR (a.order_id IS NOT NULL AND r.matched_order_id=a.order_id)))
 UNION ALL
 SELECT 'bank',b.id,coalesce('bank:'||nullif(b.tran_no,''),'bank-row:'||b.id::text),
        CASE WHEN b.matched_order_id IS NOT NULL THEN 'matched' WHEN b.match_status IN ('matched','manual_matched') THEN 'pending' ELSE coalesce(b.match_status,'unmatched') END,
        b.tran_amt,b.parsed_sender_phone,NULL::text,coalesce(b.tran_date_time,b.created_at),NULL::text,b.match_notes,NULL::text,b.matched_order_id,'Salaam Bank'
 FROM public.bank_transactions b
 WHERE lower(b.dr_cr)='cr' AND upper(b.currency_code)='USD' AND b.tran_amt>0
 AND NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.status IS DISTINCT FROM 'duplicate' AND
   (r.tx_id='bank:'||b.tran_no OR (b.matched_order_id IS NOT NULL AND r.matched_order_id=b.matched_order_id)))
 AND NOT EXISTS (SELECT 1 FROM api a WHERE b.matched_order_id IS NOT NULL AND a.order_id=b.matched_order_id)
)
SELECT l.source_kind||':'||l.id::text ledger_id,l.source_kind,l.id,l.tx_id,l.status,l.amount,l.sender_phone,l.receiver_sim,l.created_at,l.sms_body,l.admin_notes,l.matching_strategy,l.payment_provider,
 CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id',o.id,'status',o.status,'delivery_notes',o.delivery_notes,'delivery_status',o.delivery_status,'manual_action_type',o.manual_action_type,'manual_action_at',o.manual_action_at,'manual_action_note',o.manual_action_note,'manual_action_email',o.manual_action_email,'accounting_excluded',coalesce(o.payment_source='offline_unmatched_approved_excluded',false),'receiver_phone',o.receiver_phone,'package_name',o.package_name,'provider',CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object('provider_name',p.provider_name) END) END AS "order"
FROM ledger l LEFT JOIN public.orders o ON o.id=l.order_id LEFT JOIN public.providers_config p ON p.id=o.provider_id
WHERE (SELECT public.is_admin());
REVOKE ALL ON public.admin_payment_ledger FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.admin_payment_ledger TO authenticated;

create extension if not exists pg_cron;
alter table public.orders add column pending_since timestamptz;
create function private.al_pending_clock() returns trigger language plpgsql set search_path='' as $$
begin
 if new.delivery_status='pending' and new.status in ('paid','completed','payment_confirmed') then
   if tg_op='INSERT' or old.delivery_status is distinct from 'pending' or old.status not in ('paid','completed','payment_confirmed') then
     new.pending_since:=now();
   end if;
 else new.pending_since:=null;
 end if;
 return new;
end $$;
create trigger al_pending_clock before insert or update of status,delivery_status on public.orders
for each row execute function private.al_pending_clock();

create index al_pending_orders on public.orders(created_at) where delivery_status='pending' and delivered_at is null;
create function private.expire_al_pending() returns void language plpgsql set search_path='' as $$
declare candidate uuid; reason text; cutoff timestamptz:=now()-interval '6 minutes';
begin
 for candidate in select id from public.orders where delivery_status='pending' and delivered_at is null
   and status in ('paid','completed','payment_confirmed') and greatest(coalesce(pending_since,updated_at,created_at),scheduled_for)<=cutoff
 loop
   -- Match the queue-first lock order of the retry RPC. Recheck after locking.
   perform 1 from public.delivery_queue where order_id=candidate order by id for update;
   perform 1 from public.orders where id=candidate and delivery_status='pending' and delivered_at is null
    and status in ('paid','completed','payment_confirmed') and greatest(coalesce(pending_since,updated_at,created_at),scheduled_for)<=cutoff for update;
   if not found then continue; end if;
   if exists(select from public.delivery_queue where order_id=candidate and
      (status in ('completed','delivered','success') or scheduled_at>cutoff or created_at>cutoff)) then continue; end if;
   reason:='6 daqiiqo gudahood lama helin xaqiijinta gaarsiinta. ';
   if not exists(select from public.delivery_queue where order_id=candidate) then
     reason:=reason||'Dalabku safka dirista ma gelin.';
   elsif exists(select from public.delivery_queue where order_id=candidate and (dispatched_at is not null or last_attempt_at is not null or status in ('processing','verification_required') or attempts>0)) then
     reason:=reason||'Hubi natiijada shirkadda ka hor dib u dirista.';
   else reason:=reason||'Dirista lama xaqiijin.'; end if;
   update public.delivery_queue set status='failed',completed_at=now(),error_message=reason
    where order_id=candidate and status in ('pending','queued','scheduled','processing');
   update public.orders set delivery_status='failed',delivery_notes=reason,updated_at=now()
    where id=candidate and delivery_status='pending' and delivered_at is null;
 end loop;
end $$;
revoke all on function private.expire_al_pending() from public,anon,authenticated;
select cron.schedule('al-pending-six-minutes','1 second','select private.expire_al_pending()');

-- Allow a timeout retry only when the queue has never been dispatched.
CREATE OR REPLACE FUNCTION public.admin_retry_existing_order(p_order_id uuid,p_receiver_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
DECLARE o public.orders%ROWTYPE; q public.delivery_queue%ROWTYPE; target text; previous text; code text; prefixes text; stamp timestamptz:=now();
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Admin permission required'; END IF;
 target:=regexp_replace(coalesce(p_receiver_phone,''),'[^0-9]','','g');
 IF target !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Lambar sax ah geli'; END IF;
 -- Lock the queue first, matching the delivery-result RPC lock order.
 SELECT * INTO q FROM public.delivery_queue WHERE order_id=p_order_id ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR q.status IS DISTINCT FROM 'failed' OR (q.lease_expires_at IS NOT NULL AND q.lease_expires_at>stamp) THEN RAISE EXCEPTION 'Saf failed ah oo diyaar u ah dib u diris lama helin'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.delivery_status IS DISTINCT FROM 'failed' OR o.status NOT IN ('paid','completed','failed','payment_confirmed') OR o.delivered_at IS NOT NULL THEN RAISE EXCEPTION 'Dalabkan dib looma diri karo'; END IF;
 IF (SELECT count(*) FROM public.delivery_queue WHERE order_id=o.id)<>1 OR o.discovery_root_id IS NOT NULL THEN RAISE EXCEPTION 'Dalabkan wuxuu leeyahay dhowr isku-day ama discovery; hubi delivery-ga'; END IF;
 IF NOT ((coalesce(q.error_message,'') LIKE '6 daqiiqo%' AND q.dispatched_at IS NULL AND q.last_attempt_at IS NULL AND coalesce(q.attempts,0)=0 AND q.provider_response IS NULL AND q.android_device_id IS NULL AND q.lease_device_id IS NULL) OR coalesce(public.is_provider_delivery_failure(q.provider_response),false) OR lower(coalesce(q.provider_response,'')) LIKE '%no accounts found for this subscriber%') THEN RAISE EXCEPTION 'Shirkaddu si cad uma xaqiijin fashilka; hubi xirmada'; END IF;
 IF lower(q.provider_name) NOT IN ('hormuud','somtel','somnet','amtel') OR nullif(btrim(q.ussd_code),'') IS NULL OR q.ussd_code LIKE '%{%' THEN RAISE EXCEPTION 'Delivery code-kan si toos ah dib looma diri karo'; END IF;
 previous:=right(regexp_replace(coalesce(q.receiver_phone,''),'[^0-9]','','g'),9);
 IF previous !~ '^[0-9]{9}$' OR previous IS DISTINCT FROM right(regexp_replace(coalesce(o.receiver_phone,''),'[^0-9]','','g'),9) THEN RAISE EXCEPTION 'Lambarka dalabka lama xaqiijin'; END IF;
 code:=q.ussd_code;
 IF target<>previous THEN
  SELECT k.phone_prefix INTO prefixes FROM public.data_packages_config k JOIN public.providers_config p ON p.id=k.provider_id WHERE k.id=o.package_id AND p.id=o.provider_id AND lower(p.provider_name)=lower(q.provider_name);
  IF NOT FOUND THEN RAISE EXCEPTION 'Xirmada lama xaqiijin'; END IF;
  IF nullif(btrim(prefixes),'') IS NOT NULL THEN
   IF NOT EXISTS(SELECT 1 FROM unnest(regexp_split_to_array(prefixes,'[,/[:space:]]+')) x WHERE x~'^[0-9]+$' AND target LIKE x||'%') THEN RAISE EXCEPTION 'Lambarku kuma habboona xirmada'; END IF;
  ELSIF left(target,2)<>left(previous,2) THEN RAISE EXCEPTION 'Dooro lambar isla shirkadda ah'; END IF;
  IF (SELECT count(*) FROM regexp_matches(code,'(^|[^0-9])((252)?'||previous||')([^0-9]|$)','g'))<>1 OR (length(code)-length(replace(code,previous,'')))/9<>1 THEN RAISE EXCEPTION 'Delivery code-ka si ammaan ah looma beddeli karo'; END IF;
  code:=replace(code,previous,target);
 END IF;
 -- Clear the old failure before resetting the order, so existing failure
 -- triggers continue to protect new carrier results without modification.
 UPDATE public.delivery_queue SET status='pending',receiver_phone=target,ussd_code=code,
  provider_response=NULL,error_message=NULL,completed_at=NULL,dispatched_at=NULL,dispatch_device_id=NULL,
  android_device_id=NULL,sim_slot=NULL,lease_expires_at=NULL,lease_device_id=NULL,lease_renewed_at=NULL,
  last_attempt_at=NULL,scheduled_at=stamp+interval '2 seconds'
 WHERE id=q.id RETURNING * INTO q;
 IF q.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Delivery queue reset blocked'; END IF;
 UPDATE public.orders SET status='paid',delivery_status='pending',receiver_phone=target,delivered_at=NULL,
  delivery_notes='Admin retry (same delivery queue)',updated_at=stamp WHERE id=o.id RETURNING * INTO o;
 IF o.delivery_status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Order reset blocked'; END IF;
 IF NOT public.record_admin_order_retry(o.id) THEN RAISE EXCEPTION 'Retry audit failed'; END IF;
 RETURN jsonb_build_object('success',true,'order_id',o.id,'queue_id',q.id);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_retry_existing_order(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_retry_existing_order(uuid,text) TO authenticated;

-- Check the displayed state while holding locks, including for bulk actions.
create function public.al_admin_resolve(p_id uuid,p_expected text,p_cancel boolean,p_reason text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype;
begin
 if auth.uid() is null or not public.is_admin() then raise exception 'Admin permission required'; end if;
 if nullif(trim(p_reason),'') is null then raise exception 'Sababta qor'; end if;
 perform 1 from public.delivery_queue where order_id=p_id order by id for update;
 select * into o from public.orders where id=p_id for update;
 if not found or p_expected is null or p_expected not in ('pending','failed') or o.delivery_status is distinct from p_expected
   or o.status not in ('paid','completed','payment_confirmed','failed') or o.delivered_at is not null then
   raise exception 'Xaaladda dalabku way is beddeshay';
 end if;
 if exists(select from public.delivery_queue where order_id=p_id and
   (lease_expires_at>now() or status in ('processing','verification_required','completed','delivered'))) then
   raise exception 'Hubi natiijada dirista marka hore';
 end if;
 if not p_cancel then return public.admin_mark_order_delivered(p_id,p_reason); end if;
 update public.delivery_queue set status='failed',completed_at=now(),error_message='Admin cancelled'
 where order_id=p_id and status in ('scheduled','pending','queued');
 update public.orders set status='cancelled',delivery_status='cancelled',manual_action_type='cancelled',
 manual_action_by=auth.uid(),manual_action_email=auth.jwt()->>'email',manual_action_at=now(),manual_action_note=trim(p_reason)
 where id=p_id returning * into o;
 if o.status is distinct from 'cancelled' then raise exception 'Kansalka lama kaydin'; end if;
 return jsonb_build_object('success',true);
end $$;
revoke all on function public.al_admin_resolve(uuid,text,boolean,text) from public,anon;
grant execute on function public.al_admin_resolve(uuid,text,boolean,text) to authenticated;

create function public.al_catalog(p_provider_id uuid)
returns table(id uuid,package_name text,data_amount text,validity_days text,selling_price numeric,
 connection_type_label text,category_id uuid,provider_id uuid,display_order integer,
 phone_prefix text,is_ussd_only boolean,is_discovery_root boolean,is_active boolean,comparison_price numeric)
language sql stable security definer set search_path='' as $$
 select p.*,case when d.cost_price>p.selling_price then d.cost_price end
 from public.get_public_packages(p_provider_id,null) p join public.data_packages_config d on d.id=p.id
 where p.provider_id=p_provider_id order by p.display_order
$$;
revoke all on function public.al_catalog(uuid) from public;
grant execute on function public.al_catalog(uuid) to anon,authenticated;

create function private.check_display_provider() returns trigger language plpgsql set search_path='' as $$
begin
 if new.display_category_id is not null and not exists (
   select from public.package_categories where id=new.display_category_id and provider_id=new.provider_id
 ) then raise exception 'Dooro qayb isla shirkadda ah'; end if;
 return new;
end $$;
create trigger al_display_provider before insert or update of display_category_id,provider_id on public.data_packages_config
for each row execute function private.check_display_provider();
