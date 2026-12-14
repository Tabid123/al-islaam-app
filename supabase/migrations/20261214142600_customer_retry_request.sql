-- Keep the existing customer modal and RPC signature. A public request
-- cannot mutate a paid order or dispatch value to a new recipient.
CREATE TABLE IF NOT EXISTS public.customer_retry_requests (
  order_id uuid PRIMARY KEY REFERENCES public.orders(id) ON DELETE CASCADE,
  receiver_phone text NOT NULL CHECK (receiver_phone ~ '^[0-9]{9}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.customer_retry_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.customer_retry_requests FROM PUBLIC, anon, authenticated;
GRANT INSERT ON public.customer_retry_requests TO anon, authenticated;
GRANT SELECT, DELETE ON public.customer_retry_requests TO authenticated;
GRANT ALL ON public.customer_retry_requests TO service_role;
CREATE POLICY customer_retry_request_insert ON public.customer_retry_requests FOR INSERT TO anon, authenticated
  WITH CHECK (created_at >= now() - interval '1 minute' AND created_at <= now() + interval '1 minute'
    AND EXISTS (SELECT 1 FROM public.orders o WHERE o.id = order_id AND o.delivery_status='failed' AND o.status NOT IN ('cancelled','pending_payment') AND o.delivered_at IS NULL));
CREATE POLICY customer_retry_request_admin_read ON public.customer_retry_requests FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY customer_retry_request_admin_delete ON public.customer_retry_requests FOR DELETE TO authenticated USING (public.is_admin());
CREATE OR REPLACE FUNCTION public.retry_failed_order(p_order_id uuid,p_new_receiver_phone text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'pg_catalog' AS $function$
DECLARE v_phone text; v_count integer;
BEGIN
  v_phone := regexp_replace(coalesce(p_new_receiver_phone,''),'[^0-9]','','g');
  v_phone := regexp_replace(v_phone,'^252','');
  IF v_phone !~ '^[0-9]{9}$' THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.orders o WHERE o.id=p_order_id AND o.delivery_status='failed' AND o.status NOT IN ('cancelled','pending_payment') AND o.delivered_at IS NULL) THEN RETURN false; END IF;
  INSERT INTO public.customer_retry_requests(order_id,receiver_phone) VALUES(p_order_id,v_phone) ON CONFLICT (order_id) DO NOTHING;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count=1;
END;
$function$;
REVOKE ALL ON FUNCTION public.retry_failed_order(uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.retry_failed_order(uuid,text) TO anon,authenticated,service_role;
