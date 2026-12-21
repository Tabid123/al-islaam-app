-- Resend was blocked for clear carrier failures whose text embeds the
-- receiver number, e.g. Somtel: "AL, lambarkani 625433706 ma shaqaynayo,
-- fadlan iska hubi." The configured message has no number in it, so a plain
-- substring check misses it and admin_retry_existing_order raises
-- "Shirkaddu si cad uma xaqiijin fashilka".
--
-- Recognize failures the same way the auto-fail trigger already does:
-- normalize both sides (digits and punctuation removed) and match against
-- the active provider_response_messages, plus the known carrier phrases.
-- This only widens recognition of an already-failed delivery; the retry
-- RPC's other guards (single failed queue, no live lease, order still
-- failed, USSD code checks) are unchanged.
CREATE OR REPLACE FUNCTION public.is_provider_delivery_failure(p_response text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT coalesce(
    public.normalize_provider_text(p_response) LIKE '%lambarkani ma shaqaynayo%'
    OR public.normalize_provider_text(p_response) LIKE '%this number is not working%'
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
$$;

NOTIFY pgrst, 'reload schema';
