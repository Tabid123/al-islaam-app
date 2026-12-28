// WaafiPay payment for a SIM card order (ported from Awdheegle via the
// resellers adaptation, single-tenant for Al-Islaam).
// Credentials come from the waafipay_admin_credentials RPC (Vault), with
// WAAFIPAY_* env vars as fallback. Never log or store the upstream echo.
import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

interface PaymentRequest {
  orderId: string;
  amount: number;
  paymentPhone: string;
  paymentProvider: string;
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function normalizeMsisdn(phone: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('252')) return digits;
  if (digits.startsWith('0')) return '252' + digits.slice(1);
  return '252' + digits;
}

const cents = (n: unknown) => Math.round(Number(n) * 100);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });

  try {
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );

    const body = (await req.json()) as PaymentRequest;
    const { orderId, amount, paymentPhone, paymentProvider } = body || ({} as PaymentRequest);
    if (!orderId || !paymentPhone || !paymentProvider || !(Number(amount) > 0)) {
      return json({ success: false, error: 'Xogta lacag-bixinta way dhiman tahay (qiimo, lambar, ama adeeg)' }, 400);
    }

    const { data: order, error: orderErr } = await admin
      .from('sim_card_orders')
      .select('id, catalog_id, user_id, price, payment_status, sim_number, sim_provider')
      .eq('id', orderId)
      .maybeSingle();
    if (orderErr || !order) return json({ success: false, error: 'Order not found' }, 404);
    if (order.payment_status === 'paid') return json({ success: true, message: 'Already paid' });

    // Amount must match the stored order price exactly.
    if (cents(amount) !== cents(order.price)) {
      return json({ success: false, error: 'Amount mismatch' }, 422);
    }

    // Catalog price validation: the order price must equal the catalog
    // price for the chosen SIM provider option (client cannot set price).
    if (!order.catalog_id) {
      return json({ success: false, error: 'SIM catalog reference missing' }, 422);
    }
    const { data: catalog } = await admin
      .from('sim_cards_catalog')
      .select('id, number, providers, is_active, sold_at')
      .eq('id', order.catalog_id)
      .maybeSingle();
    if (!catalog || !catalog.is_active) {
      return json({ success: false, error: 'SIM card lama heli karo' }, 422);
    }
    if (catalog.sold_at) {
      return json({ success: false, error: 'SIM-kan waa la iibsaday' }, 409);
    }
    const options = Array.isArray(catalog.providers) ? catalog.providers : [];
    const option = options.find(
      (o: any) => String(o?.provider || '').toLowerCase() === String(order.sim_provider || '').toLowerCase(),
    );
    const catalogPrice = option
      ? parseFloat(String(option.price || '').replace(/[^\d.]/g, ''))
      : NaN;
    if (!option || !(catalogPrice > 0) || cents(catalogPrice) !== cents(order.price)) {
      return json({ success: false, error: 'Catalog price mismatch' }, 422);
    }

    // Payment provider must be enabled for SIM cards and the payer number
    // must start with one of its prefixes (prefix_code may be '61,77').
    const { data: payProvider } = await admin
      .from('payment_providers_config')
      .select('provider_name, prefix_code, is_active, enabled_for_sim_cards')
      .eq('provider_name', paymentProvider)
      .maybeSingle();
    if (!payProvider || !payProvider.is_active || !payProvider.enabled_for_sim_cards) {
      return json({ success: false, error: 'Adeegga lacag-bixinta lama heli karo' }, 422);
    }
    const prefixes = String(payProvider.prefix_code || '')
      .split(/[\s,]+/)
      .map((p) => p.trim())
      .filter((p) => /^\d{2}$/.test(p));
    const localPhone = normalizeMsisdn(paymentPhone).slice(3);
    if (prefixes.length && !prefixes.some((p) => localPhone.startsWith(p))) {
      return json({ success: false, error: `Lambarku waa inuu ku bilowdaa: ${prefixes.join(' ama ')}` }, 422);
    }

    // Claim the order so a double-tap / concurrent invoke cannot charge twice.
    const { data: claimed } = await admin
      .from('sim_card_orders')
      .update({ payment_status: 'processing', payment_provider: paymentProvider, payment_phone: localPhone })
      .eq('id', orderId)
      .in('payment_status', ['pending', 'failed'])
      .select('id');
    if (!claimed?.length) {
      return json({ success: false, error: 'Dalabkan waa la wadaa, fadlan sug' }, 409);
    }

    // Vault credentials via RPC, env fallback.
    const { data: credentials } = await admin.rpc('waafipay_admin_credentials');
    const apiUserId = credentials?.api_user_id || Deno.env.get('WAAFIPAY_API_USER_ID');
    const apiKey = credentials?.api_key || Deno.env.get('WAAFIPAY_API_KEY');
    const merchantUid = credentials?.merchant_uid || Deno.env.get('WAAFIPAY_MERCHANT_UID');
    const rpcInactive = credentials && credentials.is_active === false && !Deno.env.get('WAAFIPAY_API_KEY');
    if (!apiUserId || !apiKey || !merchantUid || rpcInactive) {
      await admin.from('sim_card_orders')
        .update({ payment_status: 'failed', error_message: 'WaafiPay credentials not configured' })
        .eq('id', orderId);
      return json({ success: false, error: 'WaafiPay hadda ma shaqaynayo' }, 500);
    }

    const msisdn = normalizeMsisdn(paymentPhone);
    const amountStr = Number(order.price).toFixed(2);
    const referenceId = `SIM-${orderId.slice(0, 8)}-${Date.now()}`;
    const invoiceId = `INV-${orderId.slice(0, 8)}-${Date.now()}`;
    const waafiUrl = credentials?.environment === 'sandbox'
      ? 'https://sandbox.waafipay.com/asm'
      : 'https://api.waafipay.net/asm';

    let waafiResp: any = null;
    let httpStatus = 0;
    try {
      const resp = await fetch(waafiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          schemaVersion: '1.0',
          requestId: crypto.randomUUID(),
          timestamp: new Date().toISOString(),
          channelName: 'WEB',
          serviceName: 'API_PURCHASE',
          serviceParams: {
            merchantUid,
            apiUserId,
            apiKey,
            paymentMethod: 'MWALLET_ACCOUNT',
            payerInfo: { accountNo: msisdn },
            transactionInfo: {
              referenceId,
              invoiceId,
              amount: amountStr,
              currency: 'USD',
              description: `SIM Card Order ${orderId.slice(0, 8)}`,
            },
          },
        }),
      });
      httpStatus = resp.status;
      const text = await resp.text();
      try { waafiResp = JSON.parse(text); } catch { waafiResp = { raw: text }; }
    } catch (err) {
      await admin.from('sim_card_orders')
        .update({
          payment_status: 'failed',
          error_message: `Network error: ${(err as Error).message}`,
          waafipay_response: { error: (err as Error).message },
        })
        .eq('id', orderId);
      return json({ success: false, error: 'Network error contacting WaafiPay' }, 502);
    }

    const responseCode: string | undefined = waafiResp?.responseCode;
    const responseMsg: string = waafiResp?.responseMsg || waafiResp?.errorCode || 'Unknown response';
    const txId: string | undefined = waafiResp?.params?.transactionId || waafiResp?.params?.txId;
    const refId: string = waafiResp?.params?.referenceId || referenceId;
    const isSuccess = responseCode === '2001';

    // Store only non-secret fields; never the full upstream echo.
    await admin.from('sim_card_orders')
      .update({
        payment_status: isSuccess ? 'paid' : 'failed',
        waafipay_transaction_id: txId || null,
        waafipay_reference_id: refId,
        waafipay_response: { responseCode, responseMsg, transactionId: txId || null, referenceId: refId },
        error_message: isSuccess ? null : responseMsg,
      })
      .eq('id', orderId);

    if (isSuccess) {
      await admin.from('sim_cards_catalog')
        .update({ sold_at: new Date().toISOString() })
        .eq('id', order.catalog_id)
        .is('sold_at', null);
      return json({ success: true, message: 'Payment successful', transactionId: txId, referenceId: refId });
    }
    return json({ success: false, error: responseMsg, responseCode, httpStatus });
  } catch (err) {
    console.error('[waafipay-simcard] fatal', (err as Error).message);
    return json({ success: false, error: (err as Error).message }, 500);
  }
});
