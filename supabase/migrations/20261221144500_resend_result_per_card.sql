-- Each resend keeps its own result on its audit row, so every
-- "Dib u dir 2aad / 3aad / ..." card can show its own outcome.
-- The delivery_queue row is reused and overwritten on every resend, so
-- without this snapshot only the latest result exists.
ALTER TABLE public.admin_order_retry_audit
  ADD COLUMN IF NOT EXISTS result_status text,
  ADD COLUMN IF NOT EXISTS result_response text,
  ADD COLUMN IF NOT EXISTS result_at timestamptz;

-- When a resend resets the queue row (terminal -> pending), snapshot the
-- outgoing result onto the latest audit row that has no result yet.
CREATE OR REPLACE FUNCTION public.snapshot_resend_result()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.status IN ('failed', 'completed', 'timeout', 'verification_required')
     AND NEW.status = 'pending'
     AND (OLD.provider_response IS NOT NULL OR OLD.error_message IS NOT NULL) THEN
    UPDATE public.admin_order_retry_audit
       SET result_status = OLD.status,
           result_response = COALESCE(OLD.provider_response, OLD.error_message),
           result_at = COALESCE(OLD.completed_at, OLD.last_attempt_at, now())
     WHERE id = (
       SELECT id FROM public.admin_order_retry_audit
        WHERE order_id = OLD.order_id AND result_status IS NULL
        ORDER BY requested_at DESC
        LIMIT 1
     );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS snapshot_resend_result ON public.delivery_queue;
CREATE TRIGGER snapshot_resend_result
  BEFORE UPDATE OF status ON public.delivery_queue
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_resend_result();

-- When an attempt reaches a terminal state, record that result on the
-- latest audit row (the resend that caused this attempt) if it has none.
CREATE OR REPLACE FUNCTION public.capture_resend_result()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.status IN ('failed', 'completed', 'timeout', 'verification_required')
     AND OLD.status IS DISTINCT FROM NEW.status THEN
    UPDATE public.admin_order_retry_audit
       SET result_status = NEW.status,
           result_response = COALESCE(NEW.provider_response, NEW.error_message),
           result_at = COALESCE(NEW.completed_at, NEW.last_attempt_at, now())
     WHERE id = (
       SELECT id FROM public.admin_order_retry_audit
        WHERE order_id = NEW.order_id AND result_status IS NULL
        ORDER BY requested_at DESC
        LIMIT 1
     );
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS capture_resend_result ON public.delivery_queue;
CREATE TRIGGER capture_resend_result
  AFTER UPDATE OF status ON public.delivery_queue
  FOR EACH ROW EXECUTE FUNCTION public.capture_resend_result();

NOTIFY pgrst, 'reload schema';
