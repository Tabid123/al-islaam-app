CREATE OR REPLACE FUNCTION public.admin_approve_unmatched_nonfinancial(p_receipt_id uuid,p_reason text,p_receiver text,p_provider_id uuid DEFAULT NULL,p_package_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
DECLARE r public.payment_receipts%ROWTYPE; k public.data_packages_config%ROWTYPE; oid uuid; actor uuid:=auth.uid(); stamp timestamptz:=now(); sender text; ref text;
BEGIN
 IF actor IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Admin permission required'; END IF;
 IF nullif(btrim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'Approval reason required'; END IF;
 IF coalesce(p_receiver,'') !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Lambar sax ah geli'; END IF;
 SELECT * INTO r FROM public.payment_receipts WHERE id=p_receipt_id FOR UPDATE;
 IF NOT FOUND OR r.status IS DISTINCT FROM 'unmatched' OR r.matched_order_id IS NOT NULL OR r.amount<=0 THEN RAISE EXCEPTION 'Receipt-kan hore ayaa loo maareeyey'; END IF;
 sender:=right(regexp_replace(r.sender_phone,'[^0-9]','','g'),9);
 IF sender !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Sender phone is invalid'; END IF;
 ref:=coalesce(nullif(btrim(r.tx_id),''),'unmatched:'||r.id::text);
 IF EXISTS(SELECT 1 FROM public.orders WHERE tx_id=ref) THEN RAISE EXCEPTION 'Receipt-kan dalab hore ayuu ku xiran yahay'; END IF;
 IF p_package_id IS NOT NULL THEN
   SELECT * INTO k FROM public.data_packages_config WHERE id=p_package_id AND provider_id=p_provider_id AND is_active AND selling_price=r.amount;
   IF NOT FOUND THEN RAISE EXCEPTION 'Xirmada lama xaqiijin'; END IF;
 END IF;
 INSERT INTO public.orders(customer_phone,sender_phone,receiver_phone,package_id,provider_id,package_name,data_amount,selling_price,cost_price,status,delivery_status,payment_source,is_manual,tx_id,delivered_at,manual_action_type,manual_action_note,manual_action_at,manual_action_by,manual_action_email)
 VALUES(sender,sender,p_receiver,NULL,p_provider_id,coalesce(k.package_name,'Approved manual ,'completed','delivered','offline_unmatched_approved_excluded',true,ref,stamp,'approved',btrim(p_reason),stamp,actor,auth.jwt()->>'email')
 RETURNING id INTO oid;
 UPDATE public.payment_receipts SET status='matched',matched_order_id=oid,admin_notes=concat_ws(' | ',nullif(r.admin_notes,''),'Approved (excluded from accounting): '||btrim(p_reason)),processed_at=stamp WHERE id=r.id;
 RETURN jsonb_build_object('success',true,'order_id',oid);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_approve_unmatched_nonfinancial(uuid,text,text,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_approve_unmatched_nonfinancial(uuid,text,text,uuid,uuid) TO authenticated;
||r.amount::text),k.data_amount,0,0,'completed','delivered','offline_unmatched_approved',true,ref,stamp,'approved',btrim(p_reason),stamp,actor,auth.jwt()->>'email')
 RETURNING id INTO oid;
 UPDATE public.payment_receipts SET status='matched',matched_order_id=oid,admin_notes=concat_ws(' | ',nullif(r.admin_notes,''),'Approved by admin: '||btrim(p_reason)),processed_at=stamp WHERE id=r.id;
 RETURN jsonb_build_object('success',true,'order_id',oid);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_approve_unmatched_nonfinancial(uuid,text,text,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_approve_unmatched_nonfinancial(uuid,text,text,uuid,uuid) TO authenticated;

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
 CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id',o.id,'status',o.status,'delivery_status',o.delivery_status,'accounting_excluded',coalesce(o.payment_source='offline_unmatched_approved_excluded',false),'receiver_phone',o.receiver_phone,'package_name',o.package_name,'provider',CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object('provider_name',p.provider_name) END) END AS "order"
FROM ledger l LEFT JOIN public.orders o ON o.id=l.order_id LEFT JOIN public.providers_config p ON p.id=o.provider_id
WHERE (SELECT public.is_admin());
REVOKE ALL ON public.admin_payment_ledger FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.admin_payment_ledger TO authenticated;
