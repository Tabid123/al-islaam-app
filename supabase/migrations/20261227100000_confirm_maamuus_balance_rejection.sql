-- Register the explicit carrier rejection in the existing failure catalog.
-- The existing delivery_queue triggers then classify it as failed even when
-- an older APK reports timeout. Do not change true unknown-response timeouts.
INSERT INTO public.provider_response_messages (provider_name, message_so, message_en, is_active, display_order)
SELECT 'Hormuud', 'Haraagaagu kuma filna', 'Your balance is insufficient', true, 5
WHERE NOT EXISTS (
  SELECT 1 FROM public.provider_response_messages
  WHERE lower(provider_name) = 'hormuud'
    AND lower(trim(message_so)) = 'haraagaagu kuma filna'
);
UPDATE public.provider_response_messages
SET is_active = true
WHERE lower(provider_name) = 'hormuud'
  AND lower(trim(message_so)) = 'haraagaagu kuma filna'
  AND NOT is_active;

-- Repair only confirmed, latest rejected attempts which are still timeout.
-- Existing failure triggers sync the corresponding order. Never touch
-- approved/delivered/cancelled orders, later attempts, or send/charge anything.
UPDATE public.delivery_queue q
SET status = 'failed',
    error_message = q.provider_response,
    completed_at = NULL
FROM public.orders o
WHERE o.id = q.order_id
  AND q.status = 'timeout'
  AND o.delivery_status = 'timeout'
  AND o.manual_action_type IS DISTINCT FROM 'approved'
  AND lower(coalesce(q.provider_name, '')) = 'hormuud'
  AND lower(coalesce(q.provider_response, '')) LIKE '%haraagaagu kuma filna%'
  AND NOT EXISTS (
    SELECT 1 FROM public.delivery_queue other
    WHERE other.order_id = q.order_id AND other.id <> q.id
      AND (other.created_at > q.created_at OR other.status IN ('pending', 'scheduled', 'processing', 'completed'))
  );
