-- Maamuus $0.60 resend unblock (order stuck after manual retry).
--
-- SCHEMA AUDIT (2026-12-25, corrected after live error
-- "relation public.verified_receipts does not exist"):
-- There is NO public.verified_receipts table in Al-Islaam. The real
-- receipts table is public.payment_receipts (id, sender_phone, amount,
-- receiver_sim, sms_body, tx_id, status, matched_order_id, ...).
-- public.app_settings columns are setting_key / setting_value /
-- text_value -- NOT key/value. This migration intentionally does not
-- read either table; every table/column below was checked against
-- repo migrations (20260920132125 base schema + later ALTERs):
--   public.delivery_queue: id, order_id, provider_name, receiver_phone,
--     ussd_code, status, attempts, error_message, android_device_id,
--     sim_slot, last_attempt_at, completed_at, provider_response,
--     scheduled_at, dispatched_at, dispatch_device_id, created_at,
--     lease_expires_at, lease_device_id, lease_renewed_at
--   public.orders: id, receiver_phone, package_id, provider_id, status,
--     delivery_status, delivery_notes, delivered_at, manual_action_by,
--     manual_action_at, manual_action_note, manual_action_email,
--     manual_action_type, discovery_root_id, scheduled_for,
--     pending_since (20261220165000), created_at, updated_at
--   public.data_packages_config: id, provider_id, phone_prefix
--   public.providers_config: id, provider_name
--   functions: public.is_admin(), public.is_provider_delivery_failure(text),
--     public.admin_mark_order_delivered(uuid,text),
--     public.record_admin_order_retry(uuid), private.expire_al_pending()

-- Preflight: fail clearly, before any change, if the real schema is absent.
DO $$
BEGIN
  IF to_regclass('public.payment_receipts') IS NULL THEN
    RAISE EXCEPTION 'public.payment_receipts missing - wrong database/project';
  END IF;
  IF to_regclass('public.delivery_queue') IS NULL
     OR to_regclass('public.orders') IS NULL THEN
    RAISE EXCEPTION 'delivery_queue/orders missing - wrong database/project';
  END IF;
  PERFORM 1 FROM information_schema.columns
   WHERE table_schema='public' AND table_name='app_settings'
     AND column_name IN ('setting_key','setting_value','text_value')
   HAVING count(*)=3;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'app_settings setting_key/setting_value/text_value missing';
  END IF;
END $$;

-- Idempotent guard for the one later-added column this file relies on.
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS pending_since timestamptz;
--
-- 1) private.expire_al_pending() flipped the order to failed after the
--    six-minute timeout but left queue rows in 'verification_required'
--    untouched forever. al_admin_resolve() then always raised
--    'Hubi natiijada dirista marka hore' and admin retry could not run.
--    Terminalise stale verification_required rows (no carrier response,
--    lease expired, older than six minutes) as failed with the same
--    six-minute reason, including when the order is already failed.
-- 2) al_admin_resolve(): only block on a live lease or a recent
--    processing/verification_required row, not a stale one.
-- 3) admin_retry_existing_order(): tolerate multiple queue rows (the
--    Abdiqafar manual retry inserts a second row, which permanently
--    failed the old count<>1 guard), block only when another row is
--    still live, and rebuild a malformed '*212*|menu1,menu2' code to
--    '*212*<receiver>#|menu1,menu2' before re-queueing.

CREATE OR REPLACE FUNCTION private.expire_al_pending() RETURNS void
LANGUAGE plpgsql SET search_path='' AS $$
DECLARE candidate uuid; reason text; cutoff timestamptz:=now()-interval '6 minutes';
BEGIN
 -- Stale verification_required rows: carrier never responded.
 UPDATE public.delivery_queue
    SET status='failed', completed_at=now(),
        error_message='6 daqiiqo gudahood lama helin xaqiijinta gaarsiinta. Hubi natiijada shirkadda ka hor dib u dirista.'
  WHERE status='verification_required'
    AND provider_response IS NULL
    AND (lease_expires_at IS NULL OR lease_expires_at<=now())
    AND coalesce(last_attempt_at, dispatched_at, created_at)<=cutoff;
 FOR candidate IN SELECT id FROM public.orders WHERE delivery_status='pending' AND delivered_at IS NULL
   AND status IN ('paid','completed','payment_confirmed') AND greatest(coalesce(pending_since,updated_at,created_at),scheduled_for)<=cutoff
 LOOP
   PERFORM 1 FROM public.delivery_queue WHERE order_id=candidate ORDER BY id FOR UPDATE;
   PERFORM 1 FROM public.orders WHERE id=candidate AND delivery_status='pending' AND delivered_at IS NULL
    AND status IN ('paid','completed','payment_confirmed') AND greatest(coalesce(pending_since,updated_at,created_at),scheduled_for)<=cutoff FOR UPDATE;
   IF NOT FOUND THEN CONTINUE; END IF;
   IF EXISTS(SELECT FROM public.delivery_queue WHERE order_id=candidate AND
      (status IN ('completed','delivered','success') OR scheduled_at>cutoff OR created_at>cutoff)) THEN CONTINUE; END IF;
   reason:='6 daqiiqo gudahood lama helin xaqiijinta gaarsiinta. ';
   IF NOT EXISTS(SELECT FROM public.delivery_queue WHERE order_id=candidate) THEN
     reason:=reason||'Dalabku safka dirista ma gelin.';
   ELSIF EXISTS(SELECT FROM public.delivery_queue WHERE order_id=candidate AND (dispatched_at IS NOT NULL OR last_attempt_at IS NOT NULL OR status IN ('processing','verification_required') OR attempts>0)) THEN
     reason:=reason||'Hubi natiijada shirkadda ka hor dib u dirista.';
   ELSE reason:=reason||'Dirista lama xaqiijin.'; END IF;
   UPDATE public.delivery_queue SET status='failed',completed_at=now(),error_message=reason
    WHERE order_id=candidate AND status IN ('pending','queued','scheduled','processing','verification_required');
   UPDATE public.orders SET delivery_status='failed',delivery_notes=reason,updated_at=now()
    WHERE id=candidate AND delivery_status='pending' AND delivered_at IS NULL;
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION private.expire_al_pending() FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.al_admin_resolve(p_id uuid,p_expected text,p_cancel boolean,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE o public.orders%ROWTYPE;
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RAISE EXCEPTION 'Admin permission required'; END IF;
 IF nullif(trim(p_reason),'') IS NULL THEN RAISE EXCEPTION 'Sababta qor'; END IF;
 PERFORM 1 FROM public.delivery_queue WHERE order_id=p_id ORDER BY id FOR UPDATE;
 SELECT * INTO o FROM public.orders WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR p_expected IS NULL OR p_expected NOT IN ('pending','failed') OR o.delivery_status IS DISTINCT FROM p_expected
   OR o.status NOT IN ('paid','completed','payment_confirmed','failed') OR o.delivered_at IS NOT NULL THEN
   RAISE EXCEPTION 'Xaaladda dalabku way is beddeshay';
 END IF;
 IF EXISTS(SELECT FROM public.delivery_queue WHERE order_id=p_id AND
   (lease_expires_at>now() OR status IN ('completed','delivered')
    OR (status IN ('processing','verification_required')
        AND coalesce(lease_expires_at, coalesce(last_attempt_at,dispatched_at,created_at)+interval '6 minutes')>now()))) THEN
   RAISE EXCEPTION 'Hubi natiijada dirista marka hore';
 END IF;
 IF NOT p_cancel THEN RETURN public.admin_mark_order_delivered(p_id,p_reason); END IF;
 UPDATE public.delivery_queue SET status='failed',completed_at=now(),error_message='Admin cancelled'
 WHERE order_id=p_id AND status IN ('scheduled','pending','queued','verification_required');
 UPDATE public.orders SET status='cancelled',delivery_status='cancelled',manual_action_type='cancelled',
 manual_action_by=auth.uid(),manual_action_email=auth.jwt()->>'email',manual_action_at=now(),manual_action_note=trim(p_reason)
 WHERE id=p_id RETURNING * INTO o;
 IF o.status IS DISTINCT FROM 'cancelled' THEN RAISE EXCEPTION 'Kansalka lama kaydin'; END IF;
 RETURN jsonb_build_object('success',true);
END $$;
REVOKE ALL ON FUNCTION public.al_admin_resolve(uuid,text,boolean,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.al_admin_resolve(uuid,text,boolean,text) TO authenticated;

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
 IF o.discovery_root_id IS NOT NULL THEN RAISE EXCEPTION 'Dalabkan waa discovery; hubi delivery-ga'; END IF;
 IF EXISTS (SELECT 1 FROM public.delivery_queue WHERE order_id=o.id AND id<>q.id AND (status IN ('pending','queued','scheduled','processing','verification_required') OR (lease_expires_at IS NOT NULL AND lease_expires_at>stamp))) THEN RAISE EXCEPTION 'Diris kale ayaa wali socota; hubi natiijada marka hore'; END IF;
 IF NOT ((coalesce(q.error_message,'') LIKE '6 daqiiqo%' AND q.provider_response IS NULL) OR coalesce(public.is_provider_delivery_failure(q.provider_response),false) OR lower(coalesce(q.provider_response,'')) LIKE '%no accounts found for this subscriber%' OR (q.provider_response IS NULL AND q.ussd_code ~ '^\*(212|870|866)\*\|')) THEN RAISE EXCEPTION 'Shirkaddu si cad uma xaqiijin fashilka; hubi xirmada'; END IF;
 IF lower(q.provider_name) NOT IN ('hormuud','somtel','somnet','amtel') OR nullif(btrim(q.ussd_code),'') IS NULL OR q.ussd_code LIKE '%{%' THEN RAISE EXCEPTION 'Delivery code-kan si toos ah dib looma diri karo'; END IF;
 previous:=right(regexp_replace(coalesce(q.receiver_phone,''),'[^0-9]','','g'),9);
 IF previous !~ '^[0-9]{9}$' OR previous IS DISTINCT FROM right(regexp_replace(coalesce(o.receiver_phone,''),'[^0-9]','','g'),9) THEN RAISE EXCEPTION 'Lambarka dalabka lama xaqiijin'; END IF;
 code:=q.ussd_code;
 -- Prepared Maamuus manual retry once queued '*212*|menu1,menu2' with no
 -- receiver (bare package base). Rebuild '*212*<target>#|menu1,menu2'.
 IF code ~ '^\*(212|870|866)\*\|' THEN code:=regexp_replace(code,'^(\*(212|870|866)\*)\|','\1'||target||'#|'); END IF;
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

NOTIFY pgrst, 'reload schema';
