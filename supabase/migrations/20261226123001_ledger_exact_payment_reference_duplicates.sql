-- Applied to production via Supabase migration API as version 20261226105524.
-- The repository filename is ordered after 20261226123000 for fresh installs.
-- The same eDahab SMS can be reported as a truncated and a full body,
-- which produces separate hash IDs. Match only the complete provider Tix
-- reference of a receipt already linked to an actual delivered order.
-- Never infer a duplicate from proximity, equal amounts, or different SIMs:
-- a customer may legitimately make more than one identical payment.
-- Keep duplicate copies unlinked and available for audit, including on older clients.
-- Preserve the earlier exact tx_id guard; do not change underlying orders or receipts.

CREATE OR REPLACE VIEW public.admin_payment_ledger WITH (security_invoker=true,security_barrier=true) AS
WITH api AS (
 SELECT 'waafipay'::text source_kind,w.id,w.order_id,w.amount,w.payer_phone,coalesce(w.approved_at,w.created_at) created_at,
        CASE WHEN nullif(w.waafi_transaction_id,'') IS NOT NULL THEN 'waafipay:'||w.waafi_transaction_id ELSE 'waafipay-row:'||w.id::text END tx_id,
        w.payment_provider_id,'WaafiPay'::text payment_provider
 FROM public.waafipay_transactions w WHERE w.status='approved' AND w.amount>0
 UNION ALL
 SELECT 'edahab_api',e.id,e.order_id,e.amount,e.payer_phone,coalesce(e.approved_at,e.created_at),
        CASE WHEN nullif(e.transaction_id,'') IS NOT NULL THEN 'edahab:'||e.transaction_id ELSE 'edahab-row:'||e.id::text END,
        e.payment_provider_id,'eDahab API'
 FROM public.edahab_transactions e WHERE e.status='approved' AND e.amount>0
), ledger AS (
 SELECT 'receipt'::text source_kind,r.id,r.tx_id,
        CASE
          WHEN r.status='pending' AND mo.delivery_status='delivered' THEN 'matched'
          WHEN r.status='pending' AND r.matched_order_id IS NULL AND (
            -- Preserve the existing exact-ID duplicate guard.
            (r.tx_id IS NOT NULL AND EXISTS (
              SELECT 1 FROM public.payment_receipts done
              WHERE done.tx_id=r.tx_id AND done.id<>r.id AND done.status='matched'
            ))
            OR EXISTS (
              SELECT 1 FROM public.payment_receipts mr
              JOIN public.orders o ON o.id=mr.matched_order_id
              WHERE mr.id<>r.id AND mr.status='matched'
                AND mr.sender_phone=r.sender_phone AND mr.amount=r.amount
                AND o.delivery_status='delivered'
                AND upper(substring(mr.sms_body from '(?i)\mtix[[:space:]]*:[[:space:]]*(PP[0-9]{6}\.[0-9]{4}\.[0-9]+)\M'))
                    = upper(substring(r.sms_body from '(?i)\mtix[[:space:]]*:[[:space:]]*(PP[0-9]{6}\.[0-9]{4}\.[0-9]+)\M'))
            )
          ) THEN 'duplicate'
          ELSE r.status
        END,
        r.amount,r.sender_phone,r.receiver_sim,r.created_at,r.sms_body,r.admin_notes,r.matching_strategy,
        r.matched_order_id order_id,
        NULL::text payment_provider
 FROM public.payment_receipts r
 LEFT JOIN public.orders mo ON mo.id=r.matched_order_id
 UNION ALL
 SELECT a.source_kind,a.id,a.tx_id,CASE WHEN a.order_id IS NULL THEN 'pending' ELSE 'matched' END,a.amount,a.payer_phone,NULL::text,a.created_at,NULL::text,NULL::text,NULL::text,a.order_id,a.payment_provider
 FROM api a
 WHERE NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.status IS DISTINCT FROM 'duplicate' AND (r.tx_id=a.tx_id OR (a.order_id IS NOT NULL AND r.matched_order_id=a.order_id)))
 UNION ALL
 SELECT 'bank',b.id,coalesce('bank:'||nullif(b.tran_no,''),'bank-row:'||b.id::text),
        CASE WHEN b.matched_order_id IS NOT NULL THEN 'matched' WHEN b.match_status IN ('matched','manual_matched') THEN 'pending' ELSE coalesce(b.match_status,'unmatched') END,
        b.tran_amt,b.parsed_sender_phone,NULL::text,coalesce(b.tran_date_time,b.created_at),NULL::text,b.match_notes,NULL::text,b.matched_order_id,'Salaam Bank'
 FROM public.bank_transactions b
 WHERE lower(b.dr_cr)='cr' AND upper(b.currency_code)='USD' AND b.tran_amt>0
 AND NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.status IS DISTINCT FROM 'duplicate' AND
   (r.tx_id='bank:'||b.tran_no OR (b.matched_order_id IS NOT NULL AND r.matched_order_id=b.matched_order_id)))
 AND NOT EXISTS (SELECT 1 FROM api a WHERE b.matched_order_id IS NOT NULL AND a.order_id=b.matched_order_id)
 UNION ALL
 -- Paid orders with no linked payment record (no receipt, no approved
 -- Waafi/eDahab API row, no bank credit) were invisible in All
 -- Transactions while showing in Orders. Surface them as order rows;
 -- status 'matched' makes the UI show the delivery status (e.g. failed).
 SELECT 'order',o.id,coalesce(nullif(o.tx_id,''),'order:'||o.id::text),'matched',o.selling_price,
        coalesce(o.sender_phone,o.customer_phone),o.payment_number,o.created_at,NULL::text,NULL::text,NULL::text,o.id,o.payment_source
 FROM public.orders o
 WHERE o.status IN ('paid','completed','payment_confirmed','failed')
 AND NOT EXISTS (SELECT 1 FROM public.payment_receipts r WHERE r.status IS DISTINCT FROM 'duplicate'
   AND (r.matched_order_id=o.id OR (nullif(o.tx_id,'') IS NOT NULL AND r.tx_id=o.tx_id)))
 AND NOT EXISTS (SELECT 1 FROM api a WHERE a.order_id=o.id)
 AND NOT EXISTS (SELECT 1 FROM public.bank_transactions b WHERE b.matched_order_id=o.id
   AND lower(b.dr_cr)='cr' AND upper(b.currency_code)='USD' AND b.tran_amt>0)
)
SELECT l.source_kind||':'||l.id::text ledger_id,l.source_kind,l.id,l.tx_id,l.status,l.amount,l.sender_phone,l.receiver_sim,l.created_at,l.sms_body,l.admin_notes,l.matching_strategy,l.payment_provider,
 CASE WHEN o.id IS NULL THEN NULL ELSE jsonb_build_object('id',o.id,'status',o.status,'delivery_notes',o.delivery_notes,'delivery_status',o.delivery_status,'manual_action_type',o.manual_action_type,'manual_action_at',o.manual_action_at,'manual_action_note',o.manual_action_note,'manual_action_email',o.manual_action_email,'accounting_excluded',coalesce(o.payment_source='offline_unmatched_approved_excluded',false),'receiver_phone',o.receiver_phone,'package_name',o.package_name,'provider',CASE WHEN p.id IS NULL THEN NULL ELSE jsonb_build_object('provider_name',p.provider_name) END) END AS "order"
FROM ledger l LEFT JOIN public.orders o ON o.id=l.order_id LEFT JOIN public.providers_config p ON p.id=o.provider_id
WHERE (SELECT public.is_admin());
REVOKE ALL ON public.admin_payment_ledger FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.admin_payment_ledger TO authenticated;

NOTIFY pgrst, 'reload schema';
