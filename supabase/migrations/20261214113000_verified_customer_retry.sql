-- Retry capability is bound to the original API payment before approval.
ALTER TABLE public.waafipay_transactions ADD COLUMN IF NOT EXISTS retry_token_hash text;
ALTER TABLE public.edahab_transactions ADD COLUMN IF NOT EXISTS retry_token_hash text;
CREATE OR REPLACE FUNCTION public.queue_token_customer_retry(p_order_id uuid, p_new_receiver_phone text, p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
DECLARE
  o public.orders%ROWTYPE;
  q public.delivery_queue%ROWTYPE;
  v_payer text;
  v_original_receiver text;
  v_payment_count integer;
  v_new text;
  v_old text;
  v_pattern text;
  v_code text;
  v_queue uuid;
  v_prefix text;
  v_provider text;
BEGIN
  v_new := regexp_replace(coalesce(p_new_receiver_phone,''),'[^0-9]','','g');
  IF coalesce(p_token_hash,'') !~ '^[0-9a-f]{64}$' OR v_new !~ '^[0-9]{9}$' THEN
    RETURN jsonb_build_object('success',false,'message','Lambar sax ah geli');
  END IF;
  SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR o.delivery_status IS DISTINCT FROM 'failed' OR o.status='cancelled' OR o.delivered_at IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'message','Dalabkan dib looma diri karo');
  END IF;
  SELECT count(*),min(payer),min(receiver) INTO v_payment_count,v_payer,v_original_receiver
  FROM (
    SELECT w.payer_phone payer,w.receiver_phone receiver FROM public.waafipay_transactions w
     WHERE w.order_id=o.id AND w.status='approved' AND w.retry_token_hash=p_token_hash
       AND w.package_id=o.package_id AND w.payment_provider_id=o.payment_provider_id AND w.amount=o.selling_price AND w.amount>0
       AND o.payment_source='waafipay' AND o.tx_id='waafipay:'||w.waafi_transaction_id
    UNION ALL
    SELECT e.payer_phone,e.receiver_phone FROM public.edahab_transactions e
     WHERE e.order_id=o.id AND e.status='approved' AND e.retry_token_hash=p_token_hash
       AND e.package_id=o.package_id AND e.payment_provider_id=o.payment_provider_id AND e.amount=o.selling_price AND e.amount>0
       AND o.payment_source='edahab_api' AND o.tx_id='edahab:'||e.transaction_id
  ) payment;
  IF v_payment_count<>1 THEN
    RETURN jsonb_build_object('success',false,'message','Dalabkan qalabkan lagama xaqiijin karo. La xiriir maamulka.');
  END IF;
  IF public.is_phone_blocked(v_payer) THEN
    RETURN jsonb_build_object('success',false,'message','La xiriir maamulka');
  END IF;
  -- Only an unambiguous first failed delivery is eligible for automatic retry.
  -- Never retry a completed, active, unknown, timeout or multi-part attempt.
  IF (SELECT count(*) FROM public.delivery_queue d WHERE d.order_id=o.id) <> 1 THEN
    RETURN jsonb_build_object('success',false,'message','Maamulka ayaa u baahan inuu hubiyo dirista');
  END IF;
  SELECT * INTO q FROM public.delivery_queue d WHERE d.order_id=o.id FOR UPDATE;
  IF NOT FOUND OR q.status IS DISTINCT FROM 'failed'
    OR NOT private.al_islaam_no_subscriber_account(q.provider_response) THEN
    RETURN jsonb_build_object('success',false,'message','Jawaabta shirkadda waxay u baahan tahay xaqiijin');
  END IF;
  -- Limit initial rollout to explicit no-subscriber rejection; other outcomes require review.
  v_provider := lower(q.provider_name);
  IF NOT EXISTS (SELECT 1 FROM public.providers_config p JOIN public.data_packages_config k ON k.provider_id=p.id WHERE p.id=o.provider_id AND k.id=o.package_id AND lower(p.provider_name)=v_provider) THEN
    RETURN jsonb_build_object('success',false,'message','Xirmada dalabka lama xaqiijin');
  END IF;
  v_prefix := left(v_new,2);
  IF NOT ((v_provider='hormuud' AND v_prefix IN ('61','77')) OR
          (v_provider='somtel' AND v_prefix='62') OR
          (v_provider='somnet' AND v_prefix='68') OR
          (v_provider='amtel' AND v_prefix='71')) THEN
    RETURN jsonb_build_object('success',false,'message','Lambarku waa inuu ka tirsan yahay shirkadda xirmada');
  END IF;
  v_old := regexp_replace(regexp_replace(q.receiver_phone,'[^0-9]','','g'),'^252','');
  IF v_old IS DISTINCT FROM v_original_receiver OR v_old !~ '^[0-9]{9} OR v_new=v_old OR q.ussd_code IS NULL
     OR q.ussd_code LIKE '%{%' OR o.discovery_root_id IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'message','Geli lambar cusub ama la xiriir maamulka');
  END IF;
  -- Reuse the trusted previous instruction, changing only a unique receiver
  -- digit group. Refuse an ambiguous or unsupported template.
  v_pattern := '(^|[^0-9])((252)?' || v_old || ')([^0-9]|$)';
  IF (SELECT count(*) FROM regexp_matches(q.ussd_code,v_pattern,'g'))<>1
     OR (length(q.ussd_code)-length(replace(q.ussd_code,v_old,'')))/9<>1 THEN
    RETURN jsonb_build_object('success',false,'message','Delivery code wuxuu u baahan yahay hubin');
  END IF;
  v_code := replace(q.ussd_code,v_old,v_new);
  -- Insert a distinct attempt, not a distinct order. The old carrier response
  -- remains intact. Both writes succeed or roll back in the same transaction.
  INSERT INTO public.delivery_queue(order_id,provider_name,receiver_phone,ussd_code,package_code,pin_code,status,attempts,scheduled_at)
  VALUES(o.id,q.provider_name,v_new,v_code,q.package_code,q.pin_code,'pending',0,now())
  RETURNING id INTO v_queue;
  UPDATE public.orders SET receiver_phone=v_new, status='paid',delivery_status='pending',delivered_at=NULL,
    delivery_notes='Customer retry queued',updated_at=now() WHERE id=o.id
    RETURNING * INTO o;
  IF o.delivery_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Retry was blocked by order delivery guard';
  END IF;
  RETURN jsonb_build_object('success',true,'queued',true,'queue_id',v_queue,'message','Dalabka waxaa la geliyey safka dirista');
END;
$function$;
REVOKE ALL ON FUNCTION public.queue_token_customer_retry(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_token_customer_retry(uuid,text,text) TO service_role;


 OR v_new=v_old OR q.ussd_code IS NULL
     OR q.ussd_code LIKE '%{%' OR o.discovery_root_id IS NOT NULL THEN
    RETURN jsonb_build_object('success',false,'message','Geli lambar cusub ama la xiriir maamulka');
  END IF;
  -- Reuse the trusted previous instruction, changing only a unique receiver
  -- digit group. Refuse an ambiguous or unsupported template.
  v_pattern := '(^|[^0-9])((252)?' || v_old || ')([^0-9]|$)';
  IF (SELECT count(*) FROM regexp_matches(q.ussd_code,v_pattern,'g'))<>1
     OR (length(q.ussd_code)-length(replace(q.ussd_code,v_old,'')))/9<>1 THEN
    RETURN jsonb_build_object('success',false,'message','Delivery code wuxuu u baahan yahay hubin');
  END IF;
  v_code := replace(q.ussd_code,v_old,v_new);
  -- Insert a distinct attempt, not a distinct order. The old carrier response
  -- remains intact. Both writes succeed or roll back in the same transaction.
  INSERT INTO public.delivery_queue(order_id,provider_name,receiver_phone,ussd_code,package_code,pin_code,status,attempts,scheduled_at)
  VALUES(o.id,q.provider_name,v_new,v_code,q.package_code,q.pin_code,'pending',0,now())
  RETURNING id INTO v_queue;
  UPDATE public.orders SET receiver_phone=v_new, status='paid',delivery_status='pending',delivered_at=NULL,
    delivery_notes='Customer retry queued',updated_at=now() WHERE id=o.id
    RETURNING * INTO o;
  IF o.delivery_status IS DISTINCT FROM 'pending' THEN
    RAISE EXCEPTION 'Retry was blocked by order delivery guard';
  END IF;
  RETURN jsonb_build_object('success',true,'queued',true,'queue_id',v_queue,'message','Dalabka waxaa la geliyey safka dirista');
END;
$function$;
REVOKE ALL ON FUNCTION public.queue_token_customer_retry(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_token_customer_retry(uuid,text,text) TO service_role;


