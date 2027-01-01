-- The confirmed resend RPC writes these original-result fields as the
-- authenticated administrator. Keep the existing admin-only INSERT RLS
-- policy and the existing restriction on all other audit columns.
GRANT INSERT (previous_status, previous_response, previous_result_at)
ON TABLE public.admin_order_retry_audit TO authenticated;
NOTIFY pgrst, 'reload schema';
