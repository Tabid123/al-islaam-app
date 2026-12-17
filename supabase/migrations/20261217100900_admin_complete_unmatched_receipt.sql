CREATE OR REPLACE FUNCTION public.admin_complete_unmatched_receipt(p_receipt_id uuid,p_reason text,p_receiver text,p_provider_id uuid DEFAULT NULL,p_package_id uuid DEFAULT NULL)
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
 VALUES(sender,sender,p_receiver,p_package_id,p_provider_id,coalesce(k.package_name,'Approved manual $'||r.amount::text),k.data_amount,r.amount,0,'completed','delivered','offline_unmatched_approved',true,ref,stamp,'approved',btrim(p_reason),stamp,actor,auth.jwt()->>'email')
 RETURNING id INTO oid;
 UPDATE public.payment_receipts SET status='matched',matched_order_id=oid,admin_notes=concat_ws(' | ',nullif(r.admin_notes,''),'Approved by admin: '||btrim(p_reason)),processed_at=stamp WHERE id=r.id;
 RETURN jsonb_build_object('success',true,'order_id',oid);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_complete_unmatched_receipt(uuid,text,text,uuid,uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_complete_unmatched_receipt(uuid,text,text,uuid,uuid) TO authenticated;
