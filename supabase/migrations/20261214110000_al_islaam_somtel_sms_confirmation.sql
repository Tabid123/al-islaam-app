-- Port of the verified Riyokaab matcher; Al-Islaam adds explicit local queue ID and paid-order check.
CREATE TABLE IF NOT EXISTS private.al_islaam_sms_delivery_confirmations (
  sms_id uuid PRIMARY KEY REFERENCES public.sms_logs(id),
  queue_id uuid NOT NULL UNIQUE REFERENCES public.delivery_queue(id),
  order_id uuid NOT NULL REFERENCES public.orders(id),
  matched_at timestamptz NOT NULL DEFAULT now(),
  provider text NOT NULL CHECK (provider='somtel')
);
ALTER TABLE private.al_islaam_sms_delivery_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.al_islaam_sms_delivery_confirmations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE private.al_islaam_sms_delivery_confirmations TO service_role;
GRANT USAGE ON SCHEMA private TO service_role;
CREATE OR REPLACE FUNCTION public.confirm_al_islaam_somtel_sms(p_queue_id uuid, p_device_id text, p_sim_slot integer, p_sender text, p_sms_body text, p_received_at timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
DECLARE
  v_sender text := lower(btrim(coalesce(p_sender,'')));
  v_match text[]; v_phone text; v_amount numeric; v_count integer;
  v_qid uuid; v_oid uuid; v_smsid uuid; v_status text; v_body text;
  v_package text; v_label text; v_inserted integer;
BEGIN
  IF p_queue_id IS NULL OR nullif(btrim(p_device_id),'') IS NULL OR p_sim_slot NOT IN (1,2) OR
     p_sms_body IS NULL OR length(p_sms_body) NOT BETWEEN 35 AND 800 OR
     p_received_at IS NULL OR p_received_at NOT BETWEEN now()-interval '72 hours' AND now()+interval '30 seconds'
  THEN RETURN jsonb_build_object('success',false,'reason','invalid_input'); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.android_devices a WHERE a.device_id=p_device_id AND a.is_active
     AND a.archived_at IS NULL AND a.last_ping_at>now()-interval '15 minutes'
     AND lower(coalesce(CASE WHEN p_sim_slot=1 THEN a.sim1_provider ELSE a.sim2_provider END,''))='somtel')
  THEN RETURN jsonb_build_object('success',false,'reason','unknown_somtel_device'); END IF;
  IF v_sender='reseller' THEN
    v_match:=regexp_match(p_sms_body,'lambarkan[[:space:]]+(?:252)?([0-9]{9})[[:space:]]+u[[:space:]]+wareejiso[[:space:]]+[$]?[[:space:]]*([0-9]+(?:[.][0-9]+)?)[[:space:]]+oo[[:space:]]+(dhammays|abaal)','i');
    IF v_match IS NULL THEN RETURN jsonb_build_object('success',false,'reason','invalid_reseller_receipt'); END IF;
    v_phone:=v_match[1]; v_amount:=v_match[2]::numeric;
    IF v_amount<=0 THEN RETURN jsonb_build_object('success',false,'reason','invalid_amount'); END IF;
  ELSIF v_sender='somtel' THEN
    v_match:=regexp_match(p_sms_body,'ugu[[:space:]]+shubto[[:space:]]+(?:252)?([0-9]{9})','i');
    IF v_match IS NULL THEN RETURN jsonb_build_object('success',false,'reason','invalid_somtel_receipt'); END IF;
    v_phone:=v_match[1];
  ELSE RETURN jsonb_build_object('success',false,'reason','invalid_sender'); END IF;
  IF NOT private.al_islaam_somtel_success(p_sms_body,v_phone) THEN
    RETURN jsonb_build_object('success',false,'reason','not_approved_success');
  END IF;
  -- Count completed and failed candidates too: an old proof cannot be reassigned to a later retry.
  SELECT count(*)::integer,min(d.id::text)::uuid,min(d.order_id::text)::uuid
  INTO v_count,v_qid,v_oid FROM public.delivery_queue d JOIN public.orders o ON o.id=d.order_id
  WHERE lower(d.provider_name)='somtel' AND d.android_device_id=p_device_id
    AND d.dispatch_device_id=p_device_id AND d.sim_slot=p_sim_slot
    AND d.dispatched_at IS NOT NULL AND p_received_at BETWEEN d.dispatched_at AND d.dispatched_at+interval '120 seconds'
    AND right(regexp_replace(d.receiver_phone,'[^0-9]','','g'),9)=v_phone
    AND o.status IN ('paid','completed','payment_confirmed') AND coalesce(o.delivery_status,'')<>'cancelled'
    AND (CASE WHEN v_sender='reseller' THEN o.cost_price=v_amount
      ELSE d.ussd_code LIKE '*101#%' AND
       ((p_sms_body ~* 'Daily[[:space:]]+24[[:space:]]+Hrs' AND o.package_name ~* '24')
       OR (p_sms_body ~* 'Daily[[:space:]]+48[[:space:]]+Hrs' AND o.package_name ~* '48')) END);
  IF v_count<>1 OR v_qid IS DISTINCT FROM p_queue_id THEN RETURN jsonb_build_object('success',true,'matched',false,'reason',CASE WHEN v_count=0 THEN 'no_exact_delivery' ELSE 'ambiguous_delivery' END); END IF;
  -- Serialize proof consumption on the exact queue and order. No new USSD or retries.
  SELECT d.status,d.provider_response INTO v_status,v_body FROM public.delivery_queue d JOIN public.orders o ON o.id=d.order_id
  WHERE d.id=v_qid AND d.order_id=v_oid AND o.status IN ('paid','completed','payment_confirmed') AND o.delivery_status<>'cancelled'
  FOR UPDATE OF d,o;
  IF NOT FOUND THEN RETURN jsonb_build_object('success',true,'matched',false,'reason','queue_changed'); END IF;
  IF v_status='completed' THEN RETURN jsonb_build_object('success',true,'matched',false,'reason','already_completed'); END IF;
  IF v_status NOT IN ('processing','verification_required','timeout') THEN
     RETURN jsonb_build_object('success',true,'matched',false,'reason','not_eligible'); END IF;
  IF EXISTS(SELECT 1 FROM public.delivery_queue d WHERE d.order_id=v_oid AND d.id<>v_qid
      AND (d.status IN ('pending','queued','processing','scheduled','verification_required','completed') OR d.created_at>(SELECT created_at FROM public.delivery_queue WHERE id=v_qid)))
  THEN RETURN jsonb_build_object('success',true,'matched',false,'reason','other_attempt_exists'); END IF;
  IF EXISTS(SELECT 1 FROM private.al_islaam_sms_delivery_confirmations c WHERE c.queue_id=v_qid)
  THEN RETURN jsonb_build_object('success',true,'matched',false,'reason','proof_used'); END IF;
  v_smsid:=md5(p_device_id||'|'||p_sim_slot::text||'|'||v_sender||'|'||extract(epoch from p_received_at)::text||'|'||p_sms_body)::uuid;
  IF EXISTS(SELECT 1 FROM private.al_islaam_sms_delivery_confirmations c JOIN public.sms_logs s ON s.id=c.sms_id
       WHERE lower(s.sms_sender)=v_sender AND s.sms_body=p_sms_body
         AND abs(extract(epoch from s.received_at-p_received_at))<=15)
  THEN RETURN jsonb_build_object('success',true,'matched',false,'reason','duplicate_sms'); END IF;
  INSERT INTO public.sms_logs(id,device_id,sim_slot,sms_sender,sms_body,sms_type,tx_type,amount,counterpart_phone,received_at)
    VALUES(v_smsid,p_device_id,p_sim_slot,p_sender,p_sms_body,'outgoing','evoucher',v_amount,v_phone,p_received_at)
    ON CONFLICT (id) DO NOTHING;
  INSERT INTO private.al_islaam_sms_delivery_confirmations(sms_id,queue_id,order_id,provider)
    VALUES(v_smsid,v_qid,v_oid,'somtel') ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  IF v_inserted<>1 THEN RETURN jsonb_build_object('success',true,'matched',false,'reason','proof_used'); END IF;
  UPDATE public.delivery_queue SET status='completed',provider_response=p_sms_body,error_message=NULL,
    completed_at=p_received_at,lease_expires_at=NULL,lease_device_id=NULL WHERE id=v_qid;
  IF NOT EXISTS(SELECT 1 FROM public.delivery_queue WHERE id=v_qid AND status='completed') THEN
     RAISE EXCEPTION 'Carrier confirmation rejected by final-result guard'; END IF;
  UPDATE public.orders SET delivery_status='delivered',delivered_at=p_received_at,delivery_notes=p_sms_body
    WHERE id=v_oid AND delivery_status<>'cancelled';
  RETURN jsonb_build_object('success',true,'matched',true,'queue_id',v_qid);
END;
$function$;
REVOKE ALL ON FUNCTION public.confirm_al_islaam_somtel_sms(uuid,text,integer,text,text,timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_al_islaam_somtel_sms(uuid,text,integer,text,text,timestamptz) TO service_role;
