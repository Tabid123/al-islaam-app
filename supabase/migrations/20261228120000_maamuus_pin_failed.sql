-- Wrong-PIN carrier rejection is Failed everywhere (not Delivered/Timeout).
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
    OR public.normalize_provider_text(p_response) ~ 'pin.*galisay waa qalad'
    OR public.normalize_provider_text(p_response) LIKE '%wrong pin%'
    OR public.normalize_provider_text(p_response) LIKE '%incorrect pin%'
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


-- Backfill: "--Maamuus-- PIN-ka aad galisay waa qalad" is an explicit carrier
-- rejection. Rows misclassified as completed/delivered or timeout become
-- failed in BOTH delivery_queue and orders, so Orders, Abdiqafar and All
-- Transactions (ledger reads orders.delivery_status) show one result.
-- Only the latest attempt, never approved orders, never a later/live attempt,
-- and nothing is resent or charged. delivered_at is cleared because a wrong
-- PIN delivered nothing.
WITH bad AS (
  SELECT q.id AS queue_id, q.order_id, q.provider_response
  FROM public.delivery_queue q
  JOIN public.orders o ON o.id = q.order_id
  WHERE q.status IN ('timeout', 'completed')
    AND o.delivery_status IN ('timeout', 'delivered')
    AND o.manual_action_type IS DISTINCT FROM 'approved'
    AND public.normalize_provider_text(q.provider_response) ~ 'pin.*galisay waa qalad'
    AND NOT EXISTS (
      SELECT 1 FROM public.delivery_queue other
      WHERE other.order_id = q.order_id AND other.id <> q.id
        AND (other.created_at > q.created_at
             OR other.status IN ('pending', 'scheduled', 'processing', 'verification_required'))
    )
), q_upd AS (
  UPDATE public.delivery_queue q
  SET status = 'failed', error_message = bad.provider_response, completed_at = now()
  FROM bad WHERE q.id = bad.queue_id
  RETURNING bad.order_id, bad.provider_response
)
UPDATE public.orders o
SET delivery_status = 'failed', delivery_notes = q_upd.provider_response,
    delivered_at = NULL, updated_at = now()
FROM q_upd WHERE o.id = q_upd.order_id;

NOTIFY pgrst, 'reload schema';
