-- Explicit admin-only re-delivery of a settled order. Never charge the customer,
-- create another order/payment, or race an active delivery.
ALTER TABLE public.admin_order_retry_audit
  ADD COLUMN IF NOT EXISTS previous_status text,
  ADD COLUMN IF NOT EXISTS previous_response text,
  ADD COLUMN IF NOT EXISTS previous_result_at timestamptz;

CREATE OR REPLACE FUNCTION public.admin_confirmed_resend(
  p_order_id uuid, p_receiver_phone text, p_expected_status text,
  p_expected_updated_at timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
DECLARE
  o public.orders%ROWTYPE;
  q public.delivery_queue%ROWTYPE;
  target text;
  previous text;
  provider text;
  stamp timestamptz := now();
  original_response text;
  original_at timestamptz;
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_admin() THEN
    RAISE EXCEPTION 'Admin permission required';
  END IF;
  IF p_expected_status IS NULL OR p_expected_status NOT IN ('failed','delivered','timeout','verification_required','error')
     OR p_expected_updated_at IS NULL THEN
    RAISE EXCEPTION 'Xaaladda dalabku way is beddeshay; bogga cusbooneysii';
  END IF;
  target := regexp_replace(coalesce(p_receiver_phone,''),'[^0-9]','','g');
  IF target ~ '^252[0-9]{9}$' THEN target := right(target,9); END IF;
  IF target !~ '^[0-9]{9}$' THEN RAISE EXCEPTION 'Lambar sax ah geli'; END IF;

  -- Keep the queue-before-order lock ordering used by delivery-result RPCs.
  PERFORM 1 FROM public.delivery_queue WHERE order_id=p_order_id ORDER BY id FOR UPDATE;
  SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
  IF NOT FOUND OR o.status IS NULL OR o.status NOT IN ('paid','completed','failed','payment_confirmed')
     OR o.delivery_status IS DISTINCT FROM p_expected_status
     OR o.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Xaaladda dalabku way is beddeshay; bogga cusbooneysii';
  END IF;
  SELECT * INTO q FROM public.delivery_queue WHERE order_id=o.id ORDER BY created_at DESC,id DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Dalabkan ma laha delivery queue la xaqiijiyay; isticmaal dalab manual';
  END IF;
  provider := lower(trim(coalesce(q.provider_name,'')));

  -- Preserve the established failure/USSD/phone correction safeguards.
  IF p_expected_status='failed' AND provider IN ('hormuud','somtel','somnet','amtel') THEN
    RETURN public.admin_retry_existing_order(o.id,target);
  END IF;

  -- A confirmed resend of a success or unknown outcome can incur a second
  -- carrier cost. Do not silently resend while any attempt is still active.
  IF EXISTS (SELECT 1 FROM public.delivery_queue WHERE order_id=o.id AND
    (status IN ('pending','queued','scheduled','processing','verification_required')
     OR lease_expires_at > stamp)) THEN
    RAISE EXCEPTION 'Diris kale ayaa wali socota; hubi natiijada marka hore';
  END IF;
  -- Multiple terminal rows may be a bundle or old attempts. Replaying the
  -- latest row alone could send the wrong quantity, so require manual review.
  IF o.discovery_root_id IS NOT NULL OR
     (SELECT count(*) FROM public.delivery_queue WHERE order_id=o.id) <> 1 THEN
    RAISE EXCEPTION 'Dalabkan wuxuu leeyahay xirmooyin isku xiran ama safaf badan; hubi xirmada oo isticmaal manual';
  END IF;
  IF q.status IS NULL OR q.status NOT IN ('completed','delivered','failed','timeout','error') THEN
    RAISE EXCEPTION 'Natiijada safka lama xaqiijin';
  END IF;
  IF p_expected_status='failed' AND (q.status IS DISTINCT FROM 'failed' OR o.delivered_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Natiijadii hore lama xaqiijin; hubi order-ka';
  END IF;
  previous := right(regexp_replace(coalesce(q.receiver_phone,''),'[^0-9]','','g'),9);
  IF previous !~ '^[0-9]{9}$' OR previous IS DISTINCT FROM right(regexp_replace(coalesce(o.receiver_phone,''),'[^0-9]','','g'),9)
     OR target<>previous THEN
    RAISE EXCEPTION 'Dib u dirista noocan waxay ku kooban tahay lambarkii hore';
  END IF;

  IF provider='somlink' THEN
    -- Somlink dispatch uses the original order/package mapping.
    IF target !~ '^64[0-9]{7}$' OR NOT EXISTS(
      SELECT 1 FROM public.data_packages_config k JOIN public.providers_config p ON p.id=k.provider_id
      WHERE k.id=o.package_id AND p.id=o.provider_id AND lower(trim(p.provider_name))='somlink'
      AND k.is_active AND coalesce(k.somlink_bundle_id,0)>0 AND k.cost_price>0
    ) THEN RAISE EXCEPTION 'Xirmada Somlink lama xaqiijin'; END IF;
  ELSIF provider NOT IN ('hormuud','somtel','somnet','amtel') OR
     nullif(trim(q.ussd_code),'') IS NULL OR q.ussd_code LIKE '%{%' OR
     position(target IN q.ussd_code)=0 OR q.ussd_code ~ '^\*(212|870|866)\*\|' THEN
    RAISE EXCEPTION 'Delivery code-ka ama lambarka lama xaqiijin; isticmaal dalab manual';
  END IF;

  original_response := coalesce(q.provider_response,q.error_message,o.delivery_notes);
  original_at := coalesce(q.completed_at,o.delivered_at,q.last_attempt_at);
  -- Existing snapshot trigger preserves the previous retry's result before
  -- the next audit entry is inserted.
  UPDATE public.delivery_queue SET status='pending',receiver_phone=target,
    provider_response=NULL,error_message=NULL,somlink_response=NULL,completed_at=NULL,dispatched_at=NULL,dispatch_device_id=NULL,
    android_device_id=NULL,sim_slot=NULL,lease_expires_at=NULL,lease_device_id=NULL,lease_renewed_at=NULL,
    last_attempt_at=NULL,scheduled_at=CASE WHEN provider='somlink' THEN stamp ELSE stamp+interval '2 seconds' END
  WHERE id=q.id RETURNING * INTO q;
  IF q.status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Delivery queue reset blocked'; END IF;

  UPDATE public.orders SET status='paid',delivery_status='pending',delivered_at=NULL,
    delivery_notes='Admin confirmed resend (same delivery queue)',updated_at=stamp
    WHERE id=o.id RETURNING * INTO o;
  IF o.delivery_status IS DISTINCT FROM 'pending' THEN RAISE EXCEPTION 'Order reset blocked'; END IF;

  INSERT INTO public.admin_order_retry_audit(order_id,previous_status,previous_response,previous_result_at)
    VALUES(o.id,p_expected_status,original_response,original_at);
  RETURN jsonb_build_object('success',true,'order_id',o.id,'queue_id',q.id);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_confirmed_resend(uuid,text,text,timestamptz) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_confirmed_resend(uuid,text,text,timestamptz) TO authenticated;
NOTIFY pgrst, 'reload schema';
