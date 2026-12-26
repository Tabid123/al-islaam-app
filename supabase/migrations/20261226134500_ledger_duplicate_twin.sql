-- Live follow-up: adapted 20261226123000 only matched same tx_id;
-- tx_id differs per SIM, so twin = sender+amount, 5 min, other SIM.
-- All Transactions showed fake 'pending' beside delivered Orders
-- (25/12: 622444436 $0.10 pending on SIM 610891818 at 22:46/22:50 while
-- the same payments delivered on SIM 622444435; Orders 6 delivered,
-- ledger 8 total / 2 pending). The payment SMS reaches two SIMs/devices:
-- one invocation matches + delivers, the twin receipt is left 'pending'
-- forever. Derive the truth in the view, without deleting audit rows:
--  * pending receipt linked to a delivered order  -> 'matched'
--    (UI then shows the order delivery status, as in Orders)
--  * stale pending receipt (>15 min, so in-flight processing is never
--    hidden) with a delivered twin: same sender + amount within
--    5 minutes, represented on a different receiver SIM
--    -> 'duplicate' linked to that order (excluded from total/amount/
--    pending counts by summarizeReceipts, still visible under the
--    duplicate filter). A legit repeat payment to the same SIM is not
--    affected because the receiver SIM must differ.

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
          WHEN twin.order_id IS NOT NULL THEN 'duplicate'
          ELSE r.status
        END AS status,
        r.amount,r.sender_phone,r.receiver_sim,r.created_at,r.sms_body,r.admin_notes,r.matching_strategy,
        coalesce(r.matched_order_id,twin.order_id) order_id,
        NULL::text payment_provider
 FROM public.payment_receipts r
 LEFT JOIN public.orders mo ON mo.id=r.matched_order_id
 LEFT JOIN LATERAL (
   -- Twin receipt on another SIM: tx_id differs per SIM SMS, so match on
   -- sender_phone + amount within 5 minutes, different receiver_sim.
   SELECT mr.matched_order_id order_id
   FROM public.payment_receipts mr
   LEFT JOIN public.orders o ON o.id=mr.matched_order_id
   WHERE r.status='pending' AND r.matched_order_id IS NULL
     AND mr.id<>r.id AND mr.status='matched'
     AND mr.sender_phone=r.sender_phone AND mr.amount=r.amount
     AND mr.receiver_sim IS DISTINCT FROM r.receiver_sim
     AND abs(extract(epoch FROM (mr.created_at-r.created_at)))<=300
     AND (mr.matched_order_id IS NULL OR o.delivery_status='delivered')
   ORDER BY abs(extract(epoch FROM (mr.created_at-r.created_at)))
   LIMIT 1
 ) twin ON true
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
