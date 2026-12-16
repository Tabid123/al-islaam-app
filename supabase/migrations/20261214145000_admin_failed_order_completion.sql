-- Preserve provider failure guards for automated delivery. Allow only
-- authenticated, audited manual approval of an otherwise failed order.
CREATE OR REPLACE FUNCTION public.prevent_failed_provider_order_success()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $function$
BEGIN
  IF OLD.delivery_status IN ('failed','pending') AND NEW.delivery_status='delivered'
    AND NEW.manual_action_type='approved' AND NEW.manual_action_at IS DISTINCT FROM OLD.manual_action_at
    AND NEW.manual_action_by=auth.uid() AND public.is_admin()
    AND nullif(btrim(NEW.manual_action_note),'') IS NOT NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_queue dq WHERE dq.order_id=NEW.id AND dq.status='failed' AND public.is_provider_delivery_failure(dq.provider_response)) THEN
    NEW.status:='failed'; NEW.delivery_status:='failed'; NEW.delivered_at:=NULL;
    NEW.delivery_notes:=coalesce((SELECT nullif(dq.provider_response,'') FROM public.delivery_queue dq WHERE dq.order_id=NEW.id AND dq.status='failed' AND public.is_provider_delivery_failure(dq.provider_response) ORDER BY dq.created_at DESC LIMIT 1),NEW.delivery_notes,'Provider rejected delivery');
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.admin_mark_order_delivered(p_order_id uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
DECLARE o public.orders%ROWTYPE; actor uuid:=auth.uid(); stamp timestamptz:=now();
BEGIN
 IF actor IS NULL OR NOT public.is_admin() THEN RETURN jsonb_build_object('success',false,'message','Admin permission required'); END IF;
 IF nullif(btrim(p_reason),'') IS NULL THEN RETURN jsonb_build_object('success',false,'message','Approval reason required'); END IF;
 SELECT * INTO o FROM public.orders WHERE id=p_order_id FOR UPDATE;
 IF NOT FOUND OR o.delivery_status NOT IN ('failed','pending') OR o.status IN ('cancelled','pending_payment') THEN RETURN jsonb_build_object('success',false,'message','Order is not eligible for manual completion'); END IF;
 IF EXISTS (SELECT 1 FROM public.delivery_queue WHERE order_id=o.id AND status IN ('pending','queued','processing','scheduled','verification_required')) THEN RETURN jsonb_build_object('success',false,'message','Delivery is still active; verify it before completing'); END IF;
 UPDATE public.orders SET status='completed',delivery_status='delivered',delivered_at=stamp,
 manual_action_type='approved',manual_action_at=stamp,manual_action_by=actor,
 manual_action_email=auth.jwt()->>'email',manual_action_note=btrim(p_reason),updated_at=stamp
 WHERE id=o.id RETURNING * INTO o;
 IF o.delivery_status IS DISTINCT FROM 'delivered' THEN RAISE EXCEPTION 'Delivery guard blocked manual approval'; END IF;
 RETURN jsonb_build_object('success',true,'status',o.status,'delivery_status',o.delivery_status,'delivered_at',o.delivered_at);
END;
$fn$;
REVOKE ALL ON FUNCTION public.admin_mark_order_delivered(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_order_delivered(uuid,text) TO authenticated;
