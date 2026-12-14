-- Staged only: requires server-verified customer phone authentication.
-- No public retry RPC is introduced; only a trusted server may submit the verified payer.
CREATE OR REPLACE FUNCTION public.queue_verified_customer_retry(p_order_id uuid, p_new_receiver_phone text, p_verified_phone text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog
AS $function$
DECLARE
  o public.orders%ROWTYPE;
  q public.delivery_queue%ROWTYPE;
  v_payer text;
  v_new text;
  v_old text;
  v_pattern text;
  v_code text;
  v_queue uuid;
  v_prefix text;
  v_provider text;
BEGIN
  v_payer := regexp_replace(coalesce(p_verified_phone,''),'[^0-9]','','g');
  v_payer := regexp_replace(v_payer,'^252','');
  v_new := regexp_replace(coalesce(p_new_receiver_phone,''),'[^0-9]','','g');
  IF v_payer !~ '^[0-9]{9}$' OR v_new !~ '^[0-9]{9}$' THEN
    RETURN jsonb_build_object('success',false,'message','Lambar sax ah geli');
  END IF;
  SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR o.delivery_status IS DISTINCT FROM 'failed' OR o.status='cancelled' THEN
    RETURN jsonb_build_object('success',false,'message','Dalabkan dib looma diri karo');
  END IF;
  -- Do not trust the public orders table as payment proof. Only a protected,
  -- confirmed receipt or approved provider transaction may establish ownership.
  IF NOT (
    EXISTS (SELECT 1 FROM public.payment_receipts r
      WHERE r.matched_order_id=o.id AND r.status='matched'
        AND regexp_replace(regexp_replace(r.sender_phone,'[^0-9]','','g'),'^252','')=v_payer
        AND r.amount=o.selling_price AND r.amount>0)
    OR EXISTS (SELECT 1 FROM public.waafipay_transactions w
      WHERE w.order_id=o.id AND w.status='approved' AND w.package_id=o.package_id
        AND regexp_replace(regexp_replace(w.payer_phone,'[^0-9]','','g'),'^252','')=v_payer
        AND w.amount=o.selling_price AND w.amount>0)
  ) THEN
    RETURN jsonb_build_object('success',false,'message','Lacagta ama milkiilaha dalabka lama xaqiijin');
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
    OR NOT (public.is_provider_delivery_failure(q.provider_response) OR private.al_islaam_no_subscriber_account(q.provider_response)) THEN
    RETURN jsonb_build_object('success',false,'message','Jawaabta shirkadda waxay u baahan tahay xaqiijin');
  END IF;
  -- A failed attempt can have a terminal timestamp; only explicit carrier rejection is proof of failure.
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
  IF v_old !~ '^[0-9]{9}$' OR v_new=v_old OR q.ussd_code IS NULL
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
REVOKE ALL ON FUNCTION public.queue_verified_customer_retry(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_verified_customer_retry(uuid,text,text) TO service_role;


-- A historic failed attempt must not overwrite a newer queue's state.
-- Preserve failure classification for the newest attempt.
CREATE OR REPLACE FUNCTION public.prevent_failed_provider_order_success()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $guard$
DECLARE latest record;
BEGIN
  SELECT status,provider_response INTO latest FROM public.delivery_queue
    WHERE order_id=NEW.id ORDER BY created_at DESC,id DESC LIMIT 1;
  IF FOUND AND latest.status='failed' AND public.is_provider_delivery_failure(latest.provider_response) THEN
    NEW.status:='failed';
    NEW.delivery_status:='failed';
    NEW.delivered_at:=NULL;
    NEW.delivery_notes:=coalesce(nullif(latest.provider_response,''),NEW.delivery_notes,'Provider rejected delivery');
  END IF;
  RETURN NEW;
END;
$guard$;
CREATE OR REPLACE FUNCTION public.sync_failed_provider_delivery_to_order()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $guard$
BEGIN
  IF NEW.status='failed' AND public.is_provider_delivery_failure(NEW.provider_response)
    AND NEW.order_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.delivery_queue q WHERE q.order_id=NEW.order_id AND q.id<>NEW.id
      AND (q.created_at>NEW.created_at OR (q.created_at=NEW.created_at AND q.id>NEW.id)
        OR q.status IN ('pending','queued','processing','scheduled','completed','verification_required'))) THEN
    UPDATE public.orders SET status='failed',delivery_status='failed',
      delivery_notes=coalesce(nullif(NEW.provider_response,''),nullif(NEW.error_message,''),'Provider rejected delivery'),
      delivered_at=NULL,updated_at=now()
    WHERE id=NEW.order_id AND coalesce(delivery_status,'')<>'cancelled'
      AND (status IS DISTINCT FROM 'failed' OR delivery_status IS DISTINCT FROM 'failed' OR delivered_at IS NOT NULL);
  END IF;
  RETURN NEW;
END;
$guard$;
