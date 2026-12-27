-- Preserve existing configured provider messages; add an explicit balance rejection.
CREATE OR REPLACE FUNCTION public.is_provider_delivery_failure(p_response text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT coalesce(
    public.normalize_provider_text(p_response) LIKE '%lambarkani ma shaqaynayo%'
    OR public.normalize_provider_text(p_response) LIKE '%this number is not working%'
    -- Known carrier balance rejection, not an unconfirmed timeout.
    OR public.normalize_provider_text(p_response) ~ 'haraag(g)?(aagu|a) (kuma|kuguma) filna(n)?'
    OR public.normalize_provider_text(p_response) LIKE '%your balance is insufficient%'
    OR public.normalize_provider_text(p_response) LIKE '%insufficient balance%'
    OR public.normalize_provider_text(p_response) LIKE '%insufficient funds%'
    OR public.normalize_provider_text(p_response) LIKE '%no accounts found for this subscriber%'
    OR (
      public.normalize_provider_text(p_response) LIKE '%error occurred%'
      AND public.normalize_provider_text(p_response) LIKE '%try again%'
    )
    OR (
      public.normalize_provider_text(p_response) LIKE '%qalad baa dhacay%'
      AND public.normalize_provider_text(p_response) LIKE '%isku day mar kale%'
    )
    OR public.normalize_provider_text(p_response) LIKE '%third party response times out%'
    OR EXISTS (
      SELECT 1
      FROM public.provider_response_messages m
      WHERE m.is_active
        AND length(public.normalize_provider_text(p_response)) >= 6
        AND (
          (
            length(public.normalize_provider_text(m.message_so)) >= 6
            AND position(
              public.normalize_provider_text(m.message_so)
              IN public.normalize_provider_text(p_response)
            ) > 0
          )
          OR (
            length(public.normalize_provider_text(m.message_en)) >= 6
            AND position(
              public.normalize_provider_text(m.message_en)
              IN public.normalize_provider_text(p_response)
            ) > 0
          )
        )
    ),
    false
  );
$function$;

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
