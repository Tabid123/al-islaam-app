-- Admin Resend failed with "permission denied for schema private".
--
-- Trigger functions that fire on admin order/queue updates live in the
-- private schema (private.al_pending_clock on public.orders,
-- private.al_islaam_sync_no_subscriber_account on public.delivery_queue,
-- private.check_display_provider on public.data_packages_config), but
-- USAGE on schema private was only granted to service_role. When an
-- authenticated admin updates an order, Postgres must resolve the trigger
-- function in private and the update is rejected.
--
-- USAGE alone does not expose private tables or data: every private table
-- still needs its own privileges and RLS, and sensitive private functions
-- keep their EXECUTE revocations. Anon is deliberately not granted.
GRANT USAGE ON SCHEMA private TO authenticated;

-- Keep the cron-only expiry function unreachable for API roles even though
-- the schema is now resolvable by authenticated users.
REVOKE ALL ON FUNCTION private.expire_al_pending() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
