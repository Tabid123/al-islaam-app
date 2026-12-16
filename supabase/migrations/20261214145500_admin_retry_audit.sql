CREATE TABLE IF NOT EXISTS public.admin_order_retry_audit (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
 requested_at timestamptz NOT NULL DEFAULT now(),
 requested_by uuid NOT NULL DEFAULT auth.uid(),
 requested_email text DEFAULT (auth.jwt()->>'email')
);
CREATE INDEX IF NOT EXISTS admin_order_retry_audit_order_time ON public.admin_order_retry_audit(order_id,requested_at DESC);
ALTER TABLE public.admin_order_retry_audit ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.admin_order_retry_audit FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.admin_order_retry_audit TO authenticated;
GRANT INSERT(order_id) ON public.admin_order_retry_audit TO authenticated;
GRANT ALL ON public.admin_order_retry_audit TO service_role;
CREATE POLICY admin_retry_audit_read ON public.admin_order_retry_audit FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY admin_retry_audit_insert ON public.admin_order_retry_audit FOR INSERT TO authenticated WITH CHECK (public.is_admin() AND requested_by=auth.uid());
CREATE OR REPLACE FUNCTION public.record_admin_order_retry(p_order_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $fn$
BEGIN
 IF auth.uid() IS NULL OR NOT public.is_admin() THEN RETURN false; END IF;
 INSERT INTO public.admin_order_retry_audit(order_id) VALUES(p_order_id);
 RETURN true;
END;
$fn$;
REVOKE ALL ON FUNCTION public.record_admin_order_retry(uuid) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.record_admin_order_retry(uuid) TO authenticated;
