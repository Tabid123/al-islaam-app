-- Only expose the order linkage to admins, never the Amtel payload.
GRANT SELECT(order_id) ON public.amtel_delivery_jobs TO authenticated;
CREATE POLICY admin_unmatched_check_amtel_job ON public.amtel_delivery_jobs FOR SELECT TO authenticated USING ((SELECT public.is_admin()));
CREATE OR REPLACE FUNCTION public.admin_approve_unmatched_nonfinancial(p_receipt_id uuid,p_reason text,p_receiver text,p_provider_id uuid DEFAULT NULL,p_package_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
DECLARE r public.payment_receipts%ROWTYPE; k public.data_packages_config%ROWTYPE; oid uuid; existing public.orders%ROWTYPE; actor uuid:=auth.uid(); stamp timestamptz:=now(); sender text; ref text;
BEGIN
 IF actor IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Admin permission required'; END IF;
 IF nullif(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'Approval reason required'; END IF;
 IF coalesce(p_receiver,'') !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Lambar sax ah geli'; END IF;
 SELECT * INTO r FROM public.payment_receipts WHERE id=p_receipt_id FOR UPDATE;
 IF NOT FOUND OR r.status IS DISTINCT FROM 'unmatched' OR r.amount<=0 THEN RAISE EXCEPTION 'Receipt-kan hore ayaa loo maareeyey'; END IF;
 sender:=right(regexp_replace(r.sender_phone,'[^0-9]','','g'),9);
 IF sender !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Sender phone is invalid'; END IF;
 ref:=coalesce(nullif(btrim(r.tx_id),''),'unmatched:'||r.id::text);
 -- Reuse only the same receipt's unfinished manual order. Serialize against
 -- all activation RPCs, which lock this order before inserting delivery work.
 SELECT * INTO existing FROM public.orders WHERE tx_id=ref FOR UPDATE;
 IF FOUND THEN
   IF existing.payment_source IS DISTINCT FROM 'offline_unmatched_retry'
      OR existing.sender_phone IS DISTINCT FROM sender
      OR existing.customer_phone IS DISTINCT FROM sender
      OR (r.matched_order_id IS NOT NULL AND r.matched_order_id<>existing.id)
      OR existing.status NOT IN ('payment_confirmed','paid','failed')
      OR existing.delivery_status NOT IN ('pending','failed')
      OR existing.delivered_at IS NOT NULL THEN
     RAISE EXCEPTION 'Receipt-kan wuxuu ku xiran yahay dalab kale ama hore loo maareeyey';
   END IF;
   IF EXISTS(SELECT 1 FROM public.payment_receipts x WHERE x.matched_order_id=existing.id AND x.id<>r.id)
      OR EXISTS(SELECT 1 FROM public.delivery_queue q WHERE q.order_id=existing.id)
      OR EXISTS(SELECT 1 FROM public.amtel_delivery_jobs j WHERE j.order_id=existing.id) THEN
     RAISE EXCEPTION 'Dalabkan delivery ayuu leeyahay; hubi dirista ka hor ansixinta';
   END IF;
   UPDATE public.orders SET status='completed',delivery_status='delivered',delivered_at=stamp,
     selling_price=0,cost_price=0,package_id=NULL,discovery_root_id=NULL,
     payment_source='offline_unmatched_approved_excluded',is_manual=true,
     manual_action_type='approved',manual_action_note=btrim(p_reason),manual_action_at=stamp,
     manual_action_by=actor,manual_action_email=auth.jwt()->>'email',updated_at=stamp
     WHERE id=existing.id RETURNING id INTO oid;
   UPDATE public.payment_receipts SET status='matched',matched_order_id=oid,
     admin_notes=concat_ws(' | ',nullif(r.admin_notes,''),'Approved (excluded from accounting): '||btrim(p_reason)),processed_at=stamp WHERE id=r.id;
   RETURN jsonb_build_object('success',true,'order_id',oid,'reused_order',true);
 END IF;
 IF r.matched_order_id IS NOT NULL THEN RAISE EXCEPTION 'Receipt-kan dalab kale ayuu ku xiran yahay'; END IF;
 IF p_package_id IS NOT NULL THEN
   SELECT * INTO k FROM public.data_packages_config WHERE id=p_package_id AND provider_id=p_provider_id AND is_active AND selling_price=r.amount;
   IF NOT FOUND THEN RAISE EXCEPTION 'Xirmada lama xaqiijin'; END IF;
 END IF;
 INSERT INTO public.orders(customer_phone,sender_phone,receiver_phone,package_id,provider_id,package_name,data_amount,selling_price,cost_price,status,delivery_status,payment_source,is_manual,tx_id,delivered_at,manual_action_type,manual_action_note,manual_action_at,manual_action_by,manual_action_email)
 VALUES(sender,sender,p_receiver,NULL,p_provider_id,coalesce(k.package_name,'Approved manual $'||r.amount::text),k.data_amount,0,0,'completed','delivered','offline_unmatched_approved_excluded',true,ref,stamp,'approved',btrim(p_reason),stamp,actor,auth.jwt()->>'email')
 RETURNING id INTO oid;
 UPDATE public.payment_receipts SET status='matched',matched_order_id=oid,admin_notes=concat_ws(' | ',nullif(r.admin_notes,''),'Approved (excluded from accounting): '||btrim(p_reason)),processed_at=stamp WHERE id=r.id;
 RETURN jsonb_build_object('success',true,'order_id',oid);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_approve_unmatched_nonfinancial(uuid,text,text,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_approve_unmatched_nonfinancial(uuid,text,text,uuid,uuid) TO authenticated;

