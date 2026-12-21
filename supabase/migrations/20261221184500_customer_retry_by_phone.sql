-- Customer self-service resend for a failed order, from any device.
-- The old path required the checkout reference stored in the browser that
-- paid, so customers on another device (or with cleared storage, or an
-- order made before that feature) were told to contact admin. This RPC
-- instead proves ownership with the customer's verified phone matching
-- the order sender/customer phone plus the approved payment, keeping all
-- other guards: failed queue only, carrier-confirmed failure, one
-- customer retry per order, same-provider receiver prefix, safe USSD
-- number replacement.
--
-- Also re-asserts normalized provider-failure matching (Somtel embeds the
-- receiver number inside its Somali failure text), idempotent.

CREATE OR REPLACE FUNCTION public.is_provider_delivery_failure(p_response text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    public.normalize_provider_text(p_response) LIKE '%lambarkani ma shaqaynayo%'
    OR public.normalize_provider_text(p_response) LIKE '%this number is not working%'
    OR public.normalize_provider_text(p_response) LIKE '%no accounts found for this subscriber%'
    OR (
      public.normalize_provider_text(p_response) LIKE '%error occurred%'
      AND public.normalize_provider_text(p_response) LIKE '%try again%'
    )
    OR (
      public.normalize_provider_text(p_response) LIKE '%qalad baa dhacay%'
      AND public.normalize_provider_text(p_response) LIKE '%isku day mar kale%'
    )
    OR public.normalize_provider_text(p_response) LIKE '%third party response times out%'
    OR EXISTS (
      SELECT 1
      FROM public.provider_response_messages m
      WHERE m.is_active
        AND length(public.normalize_provider_text(p_response)) >= 6
        AND (
          (
            length(public.normalize_provider_text(m.message_so)) >= 6
            AND position(
              public.normalize_provider_text(m.message_so)
              IN public.normalize_provider_text(p_response)
            ) > 0
          )
          OR (
            length(public.normalize_provider_text(m.message_en)) >= 6
            AND position(
              public.normalize_provider_text(m.message_en)
              IN public.normalize_provider_text(p_response)
            ) > 0
          )
        )
    ),
    false
  );
$$;

CREATE OR REPLACE FUNCTION public.customer_retry_failed_order(p_order_id uuid,p_receiver_phone text,p_customer_phone text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog, public, private AS $fn$
DECLARE o public.orders%ROWTYPE; q public.delivery_queue%ROWTYPE; target text; previous text; code text; prefixes text; stamp timestamptz:=now();
BEGIN
 IF right(regexp_replace(coalesce(p_customer_phone,''),'[^0-9]','','g'),9) !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Dalabka lama xaqiijin'; END IF;
 target:=regexp_replace(coalesce(p_receiver_phone,''),'[^0-9]','','g');
 IF target !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Lambar sax ah geli'; END IF;
 -- Lock the queue first, matching the delivery-result RPC lock order.
 SELECT * INTO q FROM public.delivery_queue WHERE order_id=p_order_id ORDER BY created_at DESC,id DESC LIMIT 1 FOR UPDATE;
 IF NOT FOUND OR q.status IS DISTINCT FROM 'failed' OR (q.lease_expires_at IS NOT NULL AND q.lease_expires_at>stamp) THEN RAISE EXCEPTION 'Saf failed ah oo diyaar u ah dib u diris lama helin'; END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.delivery_status IS DISTINCT FROM 'failed' OR o.status NOT IN ('paid','completed','failed','payment_confirmed') OR o.delivered_at IS NOT NULL THEN RAISE EXCEPTION 'Dalabkan dib looma diri karo'; END IF;
 -- Prove ownership: the verified customer phone must be the order's
 -- sender/customer phone, and the order must have an approved payment.
 -- This lets the customer resend from any device, not only the device
 -- that holds the checkout reference.
 IF NOT (
  right(regexp_replace(coalesce(p_customer_phone,''),'[^0-9]','','g'),9) IN (
    right(regexp_replace(coalesce(o.sender_phone,''),'[^0-9]','','g'),9),
    right(regexp_replace(coalesce(o.customer_phone,''),'[^0-9]','','g'),9)
  )
  AND (
   EXISTS (SELECT 1 FROM public.waafipay_transactions w WHERE w.order_id=o.id AND w.status='approved' AND o.payment_source='waafipay' AND w.amount=o.selling_price AND w.amount>0 AND w.package_id=o.package_id AND w.payment_provider_id=o.payment_provider_id AND o.tx_id='waafipay:'||w.waafi_transaction_id)
   OR EXISTS (SELECT 1 FROM public.edahab_transactions e WHERE e.order_id=o.id AND e.status='approved' AND o.payment_source='edahab_api' AND e.amount=o.selling_price AND e.amount>0 AND e.package_id=o.package_id AND e.payment_provider_id=o.payment_provider_id AND o.tx_id='edahab:'||e.transaction_id)
  )
 ) THEN RAISE EXCEPTION 'Dalabka lama xaqiijin'; END IF;
 IF EXISTS (SELECT 1 FROM private.customer_retry_log WHERE order_id=o.id) THEN RAISE EXCEPTION 'Dalabkan mar hore ayaad dib u dirtay'; END IF;
 IF (SELECT count(*) FROM public.delivery_queue WHERE order_id=o.id)<>1 OR o.discovery_root_id IS NOT NULL THEN RAISE EXCEPTION 'Dalabkan wuxuu leeyahay dhowr isku-day ama discovery; hubi delivery-ga'; END IF;
 IF NOT (public.is_provider_delivery_failure(q.provider_response) OR lower(coalesce(q.provider_response,'')) LIKE '%no accounts found for this subscriber%') THEN RAISE EXCEPTION 'Shirkaddu si cad uma xaqiijin fashilka; hubi xirmada'; END IF;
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
  delivery_notes='Customer retry (same delivery queue)',updated_at=stamp WHERE id=o.id RETURNING * INTO o;
 IF o.delivery_status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Order reset blocked'; END IF;
 INSERT INTO private.customer_retry_log(order_id,queue_id,requested_at,receiver_phone) VALUES(o.id,q.id,stamp,target);
 RETURN jsonb_build_object('success',true,'order_id',o.id,'queue_id',q.id);
END;
$fn$;

REVOKE ALL ON FUNCTION public.customer_retry_failed_order(uuid,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.customer_retry_failed_order(uuid,text,text) TO anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
