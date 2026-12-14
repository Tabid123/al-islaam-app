-- Reuse the checkout reference already used for API payment idempotency.
-- No OTP, new token, public queue permissions, or admin request.
CREATE OR REPLACE FUNCTION public.queue_customer_retry(p_order_id uuid,p_receiver_phone text,p_checkout_reference text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
DECLARE
 o public.orders%ROWTYPE; q public.delivery_queue%ROWTYPE;
 payer text; original_receiver text; payment_ref text; n integer;
 target text; previous text; prefix text; pattern text; code text; qid uuid;
BEGIN
 target:=regexp_replace(coalesce(p_receiver_phone,''),'[^0-9]','','g');
 IF target !~ '^[0-9]{9}$' THEN RETURN jsonb_build_object('success',false,'message','Lambar sax ah geli'); END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.delivery_status IS DISTINCT FROM 'failed' OR o.delivered_at IS NOT NULL OR o.status NOT IN ('paid','completed','failed') THEN
   RETURN jsonb_build_object('success',false,'message','Dalabkan dib looma diri karo');
 END IF;
 -- Payment evidence comes from protected payment tables, not public order status.
 SELECT count(*),min(p.payer),min(p.receiver),min(p.ref) INTO n,payer,original_receiver,payment_ref FROM (
  SELECT w.payer_phone payer,w.receiver_phone receiver,w.client_reference ref FROM public.waafipay_transactions w
   WHERE o.payment_source='waafipay' AND w.order_id=o.id AND w.status='approved' AND w.package_id=o.package_id
    AND w.payment_provider_id=o.payment_provider_id AND w.amount=o.selling_price AND w.amount>0
    AND o.tx_id='waafipay:'||w.waafi_transaction_id
  UNION ALL
  SELECT e.payer_phone,e.receiver_phone,e.client_reference FROM public.edahab_transactions e
   WHERE o.payment_source='edahab_api' AND e.order_id=o.id AND e.status='approved' AND e.package_id=o.package_id
    AND e.payment_provider_id=o.payment_provider_id AND e.amount=o.selling_price AND e.amount>0
    AND o.tx_id='edahab:'||e.transaction_id
  UNION ALL
  SELECT r.sender_phone,NULL::text,NULL::text FROM public.payment_receipts r
   WHERE o.payment_source NOT IN ('waafipay','edahab_api') AND r.matched_order_id=o.id AND r.status='matched'
    AND r.tx_id=o.tx_id AND r.amount=o.selling_price AND r.amount>0
 ) p;
 IF n<>1 THEN RETURN jsonb_build_object('success',false,'message','Lacagta dalabka lama xaqiijin'); END IF;
 payer:=regexp_replace(regexp_replace(coalesce(payer,''),'[^0-9]','','g'),'^252','');
 -- A legacy order without the existing checkout reference cannot be
 -- redirected to an unrelated number. It may be sent to its actual payer.
 IF NOT (payment_ref IS NOT NULL AND p_checkout_reference IS NOT NULL AND payment_ref=p_checkout_reference)
    AND target IS DISTINCT FROM payer THEN
   RETURN jsonb_build_object('success',false,'message','Dalabkan hore waxaa dib loogu diri karaa lambarka lacagta bixiyey');
 END IF;
 IF public.is_phone_blocked(payer) OR public.is_phone_blocked(target) THEN RETURN jsonb_build_object('success',false,'message','Lambarkan lama oggola'); END IF;
 -- Do not retry an active, completed, ambiguous, or multi-part delivery.
 IF (SELECT count(*) FROM public.delivery_queue d WHERE d.order_id=o.id)<>1 THEN
   RETURN jsonb_build_object('success',false,'message','Dalabkan dib looma diri karo');
 END IF;
 SELECT * INTO q FROM public.delivery_queue d WHERE d.order_id=o.id FOR UPDATE;
 IF NOT FOUND OR q.status IS DISTINCT FROM 'failed' OR NOT private.al_islaam_no_subscriber_account(q.provider_response) THEN
   RETURN jsonb_build_object('success',false,'message','Shirkaddu si cad uma xaqiijin in xirmadu fashilantay');
 END IF;
 SELECT k.phone_prefix INTO prefix FROM public.data_packages_config k JOIN public.providers_config p ON p.id=k.provider_id
 WHERE k.id=o.package_id AND p.id=o.provider_id AND lower(p.provider_name)=lower(q.provider_name) AND k.is_active AND NOT k.is_discovery_root;
 IF NOT FOUND OR o.discovery_root_id IS NOT NULL OR lower(q.provider_name) NOT IN ('hormuud','somtel','somnet','amtel') THEN
   RETURN jsonb_build_object('success',false,'message','Xirmadan dib looma diri karo');
 END IF;
 IF nullif(btrim(prefix),'') IS NOT NULL AND NOT EXISTS(SELECT 1 FROM unnest(string_to_array(prefix,',')) x WHERE btrim(x)<>'' AND target LIKE btrim(x)||'%') THEN
   RETURN jsonb_build_object('success',false,'message','Lambarku kuma habboona xirmada');
 END IF;
 previous:=regexp_replace(regexp_replace(coalesce(q.receiver_phone,''),'[^0-9]','','g'),'^252','');
 IF previous !~ '^[0-9]{9}$' OR (original_receiver IS NOT NULL AND previous IS DISTINCT FROM regexp_replace(regexp_replace(original_receiver,'[^0-9]','','g'),'^252',''))
   OR q.ussd_code IS NULL OR q.ussd_code LIKE '%{%' THEN RETURN jsonb_build_object('success',false,'message','Delivery code lama xaqiijin'); END IF;
 pattern:='(^|[^0-9])((252)?'||previous||')([^0-9]|$)';
 IF (SELECT count(*) FROM regexp_matches(q.ussd_code,pattern,'g'))<>1 OR (length(q.ussd_code)-length(replace(q.ussd_code,previous,'')))/9<>1 THEN
   RETURN jsonb_build_object('success',false,'message','Delivery code lama xaqiijin');
 END IF;
 code:=replace(q.ussd_code,previous,target);
 INSERT INTO public.delivery_queue(order_id,provider_name,receiver_phone,ussd_code,package_code,pin_code,status,attempts,scheduled_at)
 VALUES(o.id,q.provider_name,target,code,q.package_code,q.pin_code,'pending',0,now()) RETURNING id INTO qid;
 UPDATE public.orders SET receiver_phone=target,status='paid',delivery_status='pending',delivered_at=NULL,delivery_notes='Customer retry queued',updated_at=now() WHERE id=o.id RETURNING * INTO o;
 IF o.delivery_status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Retry blocked by delivery guard'; END IF;
 RETURN jsonb_build_object('success',true,'queued',true,'queue_id',qid);
END;
$fn$;
REVOKE ALL ON FUNCTION public.queue_customer_retry(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_customer_retry(uuid,text,text) TO service_role;
