import { paymentFailure } from './errors.ts';
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.57.4';
import { normalizeProviderSlug, getDeliveryInstruction, queueDeliveryWithBundling, applyFlow870PackageConfig, buildUssdCode, isUssdMalformed, hasActiveDelivery, resolvePreparedMaamuusInstruction } from './delivery.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function normalizePhone(input: unknown) {
  let n = String(input || '').replace(/\D/g, '');
  if (n.startsWith('252')) n = n.slice(3);
  if (n.startsWith('0')) n = n.slice(1);
  return n;
}
export function classifyResponse(response: any) {
  const code = String(response?.responseCode || '');
  const state = String(response?.params?.state || '').toUpperCase();
  const message = String(response?.responseMsg || '').toUpperCase();
  if (code === '2001' && state === 'APPROVED' && response?.params?.transactionId) return 'approved';
  if (['DECLINED', 'REJECTED', 'CANCELLED', 'FAILED'].includes(state) || code === '5310' || code === '5206' || message.includes('INSUFFICIENT')) return 'declined';
  // An accepted/pending or unparseable response may still have charged the payer.
  if (!code || code === '2001' || ['PENDING', 'PROCESSING'].includes(state)) return 'unknown';
  return 'failed';
}
const unknownMessage = 'Xaaladda lacag-bixinta lama xaqiijin. Ha ku celin lacagta; la xiriir adeegga macaamiisha.';

serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  // Gateway JWT verification accepts the app's publishable/anon JWT, just like
  // the existing public storefront checkout. Merchant credentials stay server-side.
  if (!req.headers.get('Authorization')) return json({ error: 'unauthorized' }, 401);
  const admin = createClient(Deno.env.get('SUPABASE_URL') || '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '', { auth: { persistSession: false, autoRefreshToken: false } });
  let transaction: any = null;
  try {
    const body = await req.json();
    const ref = String(body.client_reference || '');
    const payer = normalizePhone(body.payer_phone);
    const receiver = normalizePhone(body.receiver_phone);
    const requestedCustomer = body.customer_phone == null ? null : normalizePhone(body.customer_phone);
    const packageId = String(body.package_id || '');
    const paymentProviderId = String(body.payment_provider_id || '');
    if (!UUID.test(ref) || !UUID.test(packageId) || !UUID.test(paymentProviderId) ||
        !/^\d{9}$/.test(payer) || !/^\d{7,9}$/.test(receiver) ||
        (requestedCustomer !== null && !/^\d{9}$/.test(requestedCustomer))) {
      return json({ error: 'invalid_purchase_fields', message: 'Hubi lambarada iyo xirmada.' }, 422);
    }
    const { data: existing, error: lookupError } = await admin.from('waafipay_transactions').select('*').eq('client_reference', ref).maybeSingle();
    if (lookupError) throw lookupError;
    transaction = existing;
    const storedCustomer = transaction?.raw_response?.request_context?.customer_phone;
    const storedOffer = transaction?.raw_response?.request_context?.discovery;
    const discoveryId = String(body.discovery_id || '');
    const discoveryIndex = String(body.discovery_index ?? '');
    if (transaction && (transaction.payer_phone !== payer || transaction.receiver_phone !== receiver ||
        transaction.package_id !== packageId || transaction.payment_provider_id !== paymentProviderId ||
        (storedCustomer && requestedCustomer !== null && storedCustomer !== requestedCustomer) ||
        (storedOffer && (storedOffer.discovery_id !== discoveryId || String(storedOffer.index) !== discoveryIndex)))) {
      return json({ error: 'reference_mismatch', safe_to_retry: false,
        message: 'Lacag-bixin hore ayaa xirmo kale ku xiran. La xiriir adeegga macaamiisha si loo hubiyo ka hor lacag kale.' }, 409);
    }
    // Keep the app account distinct from the wallet payer; old clients still use payer.
    const customer = storedCustomer || requestedCustomer || payer;
    // Status recovery must never call API_PURCHASE, create an order or queue a
    // delivery. The opaque checkout reference and its original fields must match.
    if (body.action === 'status') {
      if (!transaction) return json({ payment_status: 'not_found', payment_approved: false }, 202);
      if (transaction.status === 'processing') return json({ payment_status: 'processing', payment_approved: false,
        reference_id: transaction.reference_id }, 202);
      if (transaction.status !== 'approved') return json({
        ...paymentFailure({ responseCode: transaction.response_code, responseMsg: transaction.response_message,
          params: { state: transaction.waafi_state } }, transaction.status),
        payment_status: transaction.status, reference_id: transaction.reference_id,
      }, 409);
      let deliveryStatus: string | undefined;
      if (transaction.order_id) {
        const { data: order, error: orderError } = await admin.from('orders').select('delivery_status').eq('id', transaction.order_id).single();
        if (orderError) throw orderError;
        deliveryStatus = order?.delivery_status;
      }
      let queued = transaction.order_id ? await hasActiveDelivery(admin, transaction.order_id) : false;
      if (storedOffer && transaction.order_id && !queued) {
        const { data: selection, error: selectionError } = await admin.from('ussd_package_discoveries')
          .select('id').eq('selected_order_id', transaction.order_id).in('session_state', ['selected', 'delivering', 'consumed']).limit(1).maybeSingle();
        if (selectionError) throw selectionError;
        queued = !!selection || deliveryStatus === 'delivered';
      }
      return json({ payment_status: 'approved', payment_approved: true, delivery_queued: queued,
        delivery_status: deliveryStatus, order_id: transaction.order_id || undefined, reference_id: transaction.reference_id });
    }
    if (body.action && body.action !== 'purchase') return json({ error: 'invalid_action' }, 422);
    if (transaction && transaction.status !== 'approved') {
      return json({ ...paymentFailure({ responseCode: transaction.response_code, responseMsg: transaction.response_message, params: { state: transaction.waafi_state } }, transaction.status), reference_id: transaction.reference_id }, 409);
    }
    const finalizeDiscovery = async () => {
      const { data, error } = await admin.rpc('waafipay_finalize_discovery_purchase', { p_transaction_id: transaction.id });
      if (error || !data?.order_id) throw error || new Error('Discovery dispatch failed');
      return json({ success: true, payment_approved: true, ...data, reference_id: transaction.reference_id });
    };
    // An approved retry uses its server-side price/selection snapshot even if the menu has expired.
    if (transaction?.status === 'approved' && storedOffer) return await finalizeDiscovery();
    const [{ data: pkg, error: pkgError }, { data: provider, error: providerError }] = await Promise.all([
      admin.from('data_packages_config').select('id,provider_id,category_id,package_name,data_amount,selling_price,cost_price,is_active,is_discovery_root,phone_prefix,ussd_code,menu1,menu2,sim_password,somlink_bundle_id').eq('id', packageId).maybeSingle(),
      admin.from('payment_providers_config').select('id,provider_name,is_active,payment_mode').eq('id', paymentProviderId).maybeSingle(),
    ]);
    if (pkgError || providerError) throw pkgError || providerError;
    if (!pkg || !pkg.is_active || !provider?.is_active || provider.payment_mode !== 'waafipay_api') {
      return json({ error: 'package_not_available', message: 'Xirmada ama WaafiPay ma shaqaynayo.' }, 404);
    }
    // Prepared Maamuus: known menu1+menu2 / package-linked *212* instruction
    // -> normal checkout, no discovery session required (PR #43 frontend bypass).
    const preparedInstruction = pkg.is_discovery_root
      ? await resolvePreparedMaamuusInstruction(admin, pkg)
      : null;
    let discoveryOffer: any = null;
    if (pkg.is_discovery_root && !preparedInstruction) {
      if (!UUID.test(discoveryId) || !/^\d+$/.test(discoveryIndex) || !Number.isFinite(Number(body.expected_price))) {
        return json({ error: 'discovery_selection_required', message: 'Dib u baar Maamuus, kadib dooro xirmada aad rabto.', safe_to_retry: true }, 422);
      }
      if (body.scheduled_for) return json({ error: 'discovery_schedule_not_supported', message: 'Maamuus hadda jadwal looma samayn karo. Ka saar waqtiga qorshaysan.', safe_to_retry: true }, 422);
      const { data: resolved, error: resolveError } = await admin.rpc('waafipay_resolve_discovery_offer', {
        p_discovery_id: discoveryId, p_root_package_id: packageId, p_phone: receiver,
        p_index: discoveryIndex, p_expected_price: Number(body.expected_price),
      });
      if (resolveError) throw resolveError;
      if (!resolved?.success) return json({ error: resolved?.error || 'discovery_offer_unavailable',
        message: resolved?.message || 'Xirmadan lama xaqiijin. Fadlan dib u baar Maamuus.', safe_to_retry: true }, 409);
      discoveryOffer = resolved.offer;
    } else if (discoveryId || discoveryIndex) {
      return json({ error: 'invalid_purchase_fields', message: 'Xirmada la doortay isma waafaqsana.', safe_to_retry: true }, 422);
    }
    const prefixes = String(pkg.phone_prefix || '').split(/[,/\s]+/).filter(Boolean);
    if (prefixes.length && !prefixes.some(p => receiver.startsWith(p))) return json({ error: 'invalid_receiver', message: 'Lambarka qaataha xirmadan kuma habboona.' }, 422);
    const { data: blocked } = await admin.rpc('is_phone_blocked', { p_phone: payer });
    if (blocked) return json({ error: 'blocked_payer', message: 'Lambarkan lacag-bixin looma oggola.' }, 403);
    const { data: providerConfig, error: configError } = await admin.from('providers_config').select('provider_name,is_active').eq('id', pkg.provider_id).maybeSingle();
    if (configError) throw configError;
    if (!providerConfig?.is_active) return json({ error: 'provider_not_available' }, 404);

    let scheduledFor = transaction?.raw_response?.request_context?.scheduled_for || body.scheduled_for || null;
    if (!transaction && scheduledFor && (!Number.isFinite(Date.parse(scheduledFor)) || Date.parse(scheduledFor) < Date.now() + 60000)) return json({ error: 'invalid_schedule' }, 422);
    let instruction: any = null;
    let bundleCount = 0;
    const isAmtel = normalizeProviderSlug(providerConfig.provider_name) === 'amtel';
    let amtelEnabled = false;
    if (isAmtel) {
      const { data: mapping, error: mappingError } = await admin.from('amtel_package_mapping')
        .select('enabled, offering_id, amtel_offerings!inner(amount, active)')
        .eq('package_id', pkg.id).maybeSingle();
      if (mappingError) throw mappingError;
      amtelEnabled = mapping?.enabled === true && (mapping?.amtel_offerings as any)?.active === true;
      if (amtelEnabled && Math.abs(Number(pkg.cost_price) - Number((mapping?.amtel_offerings as any)?.amount)) > 0.005) {
        return json({ error: 'amtel_price_mismatch', message: 'Qiimaha xirmada AMTEL lama xaqiijin. Lacag lagama jarin.' }, 409);
      }
    }
    const isSomlink = normalizeProviderSlug(providerConfig.provider_name) === 'somlink';
    if (isSomlink) {
      if (!Number.isInteger(Number(pkg.somlink_bundle_id)) || Number(pkg.somlink_bundle_id) <= 0 ||
          !Number.isFinite(Number(pkg.cost_price)) || Number(pkg.cost_price) <= 0) {
        return json({ error: 'somlink_package_not_configured', message: 'Xirmadan Somlink si sax ah looma diyaarin. Lacag lagama jarin.', safe_to_retry: true }, 409);
      }
      if (!transaction) {
        let ready = false;
        try {
          // Checkout and delivery must check the same authenticated backend.
          // Cloudflare is not the Somlink dispatcher and may have no credentials.
          const url = Deno.env.get('SUPABASE_URL');
          const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
          if (url && key) {
            const res = await fetch(`${url.replace(/\/+$/, '')}/functions/v1/somlink-dispatch`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
              body: JSON.stringify({ health: true }),
              redirect: 'error',
              signal: AbortSignal.timeout(25000),
            });
            if (res.ok) {
              const health = await res.json();
              ready = health?.configured === true && health?.login_ok === true;
            }
          }
        } catch { /* Fail before charging if the delivery service cannot be reached. */ }
        if (!ready) return json({ error: 'somlink_unavailable', message: 'Adeegga dirista Somlink hadda lama heli karo. Lacag lagama jarin.', safe_to_retry: true }, 409);
      }
    }
    if (!discoveryOffer && !isSomlink && !amtelEnabled) {
      instruction = preparedInstruction || await getDeliveryInstruction(admin, pkg.provider_id, pkg.id, pkg.category_id);
      const { count, error: bundleError } = await admin.from('package_delivery_rules').select('id', { head: true, count: 'exact' }).eq('source_package_id', pkg.id).eq('is_active', true);
      if (bundleError) throw bundleError;
      bundleCount = count || 0;
      if (!instruction?.code_template && !bundleCount) return json({ error: 'delivery_not_configured', message: 'Dirista xirmadan lama diyaarin. Lacag lagama jarin.' }, 409);
      if (!bundleCount) {
        const flow = applyFlow870PackageConfig(instruction.code_template, pkg, instruction);
        const code = buildUssdCode(flow.template, receiver, Number(pkg.cost_price), flow.pinCode || instruction.sim_password || '', pkg.ussd_code || '');
        if (isUssdMalformed(code).malformed) return json({ error: 'delivery_not_configured', message: 'Dirista xirmadan lama diyaarin.' }, 409);
      }
    }
    if (discoveryOffer) discoveryOffer.provider_slug = normalizeProviderSlug(providerConfig.provider_name);
    const amount = transaction ? Number(transaction.amount) : Math.round(Number(discoveryOffer?.selling_price ?? pkg.selling_price) * 100) / 100;
    const requestContext = { scheduled_for: scheduledFor, customer_phone: customer, ...(discoveryOffer ? { discovery: discoveryOffer } : {}) };
    if (!Number.isFinite(amount) || amount <= 0) return json({ error: 'invalid_package_price' }, 422);

    if (!transaction) {
      const since = new Date(Date.now() - 5 * 60000).toISOString();
      const { data: recent, error: rateError } = await admin.from('waafipay_transactions').select('status').eq('payer_phone', payer).gte('created_at', since);
      if (rateError) throw rateError;
      if ((recent || []).some(t => ['processing', 'unknown'].includes(t.status))) return json({ error: 'payment_status_unknown', message: unknownMessage }, 409);
      if ((recent || []).length >= 3) return json({ error: 'too_many_payment_attempts', message: 'Sug dhowr daqiiqo ka hor isku dayga xiga.' }, 429);
      // Retrieve Vault credentials only inside this function, never in responses/logs.
      const { data: credentials, error: credentialError } = await admin.rpc('waafipay_admin_credentials');
      if (credentialError) throw credentialError;
      if (!credentials?.api_key || !credentials.is_active) return json({ error: 'waafipay_inactive', message: 'WaafiPay hadda ma shaqaynayo.' }, 409);
      const reference = 'WP' + ref.replace(/-/g, '').slice(0, 18).toUpperCase();
      const requestId = crypto.randomUUID();
      const { data: inserted, error: insertError } = await admin.from('waafipay_transactions').insert({
        client_reference: ref, reference_id: reference, request_id: requestId, payer_phone: payer, receiver_phone: receiver,
        package_id: packageId, payment_provider_id: paymentProviderId, amount, currency: 'USD',
        environment: credentials.environment, status: 'processing', raw_response: { request_context: requestContext },
      }).select('*').single();
      if (insertError?.code === '23505') return json({ error: 'payment_status_unknown', message: unknownMessage }, 409);
      if (insertError) throw insertError;
      transaction = inserted;
      let response: any;
      try {
        const result = await fetch(credentials.environment === 'sandbox' ? 'https://sandbox.waafipay.com/asm' : 'https://api.waafipay.net/asm', {
          // Leave time for the wallet PIN prompt while staying below the gateway's
          // 150-second request timeout. A lost response still remains unconfirmed.
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(120000),
          body: JSON.stringify({ schemaVersion: '1.0', requestId, timestamp: new Date().toISOString().replace('T', ' ').replace('Z', ''),
            channelName: 'WEB', serviceName: 'API_PURCHASE', serviceParams: {
              merchantUid: credentials.merchant_uid, apiUserId: credentials.api_user_id, apiKey: credentials.api_key,
              paymentMethod: 'MWALLET_ACCOUNT', payerInfo: { accountNo: '252' + payer },
              transactionInfo: { referenceId: reference, invoiceId: reference, amount: amount.toFixed(2), currency: 'USD', description: 'Al-islaam ' + (discoveryOffer?.label || pkg.package_name) },
            } }),
        });
        if (!result.ok) throw new Error('Provider HTTP error');
        response = await result.json();
      } catch {
        await admin.from('waafipay_transactions').update({ status: 'unknown', error_message: 'Provider response could not be confirmed', updated_at: new Date().toISOString() }).eq('id', transaction.id);
        return json({ error: 'payment_status_unknown', message: unknownMessage, reference_id: reference }, 502);
      }
      let status = classifyResponse(response);
      const chargedAmount = Number(response.params?.txAmount);
      if (status === 'approved' && (!Number.isFinite(chargedAmount) || Math.abs(chargedAmount - amount) > 0.005)) status = 'unknown';
      const { data: updated, error: updateError } = await admin.from('waafipay_transactions').update({
        status, waafi_state: String(response.params?.state || ''), response_code: String(response.responseCode || ''),
        response_message: String(response.responseMsg || ''), waafi_transaction_id: response.params?.transactionId ? String(response.params.transactionId) : null,
        issuer_transaction_id: response.params?.issuerTransactionId ? String(response.params.issuerTransactionId) : null,
        // Store only non-secret fields; never store an upstream credentials echo.
        raw_response: { responseCode: response.responseCode, responseMsg: response.responseMsg,
          params: { state: response.params?.state, transactionId: response.params?.transactionId, txAmount: response.params?.txAmount },
          request_context: requestContext },
        approved_at: status === 'approved' ? new Date().toISOString() : null, updated_at: new Date().toISOString(),
      }).eq('id', transaction.id).select('*').single();
      if (updateError) throw updateError;
      transaction = updated;
      if (status !== 'approved') return json({
        ...paymentFailure(response, status),
        reference_id: reference,
      }, status === 'unknown' ? 409 : 402);
    }

    if (discoveryOffer) return await finalizeDiscovery();

    let order: any = null;
    if (transaction.order_id) {
      const { data, error } = await admin.from('orders').select('id,delivery_status').eq('id', transaction.order_id).single();
      if (error) throw error;
      order = data;
    } else {
      const txId = 'waafipay:' + transaction.waafi_transaction_id;
      const { data: existingOrder, error: orderLookupError } = await admin.from('orders').select('id,delivery_status').eq('tx_id', txId).maybeSingle();
      if (orderLookupError) throw orderLookupError;
      order = existingOrder;
      if (!order) {
        const { data, error } = await admin.from('orders').insert({
          customer_phone: customer, sender_phone: payer, receiver_phone: receiver, provider_id: pkg.provider_id,
          package_id: pkg.id, package_name: pkg.package_name, data_amount: pkg.data_amount, selling_price: amount,
          cost_price: Number(pkg.cost_price || 0), payment_provider_id: paymentProviderId, payment_source: 'waafipay',
          status: 'completed', delivery_status: 'pending', tx_id: txId, scheduled_for: scheduledFor,
        }).select('id,delivery_status').single();
        if (error?.code === '23505') {
          const existingResult = await admin.from('orders').select('id,delivery_status').eq('tx_id', txId).single();
          if (existingResult.error) throw existingResult.error;
          order = existingResult.data;
        } else {
          if (error) throw error;
          order = data;
        }
      }
      // Exactly one request owns delivery dispatch after approval, including concurrent retries.
      const { data: claim, error: claimError } = await admin.from('waafipay_transactions').update({ order_id: order.id }).eq('id', transaction.id).is('order_id', null).select('id');
      if (claimError) throw claimError;
      if (claim?.length && !isSomlink && !amtelEnabled) {
        const slug = normalizeProviderSlug(providerConfig.provider_name);
        const bundled = await queueDeliveryWithBundling(admin, order.id, pkg.id, pkg.provider_id, receiver, slug, scheduledFor);
        if (bundled === null) {
          const flow = applyFlow870PackageConfig(instruction.code_template, pkg, instruction);
          const code = buildUssdCode(flow.template, receiver, Number(pkg.cost_price), flow.pinCode || instruction.sim_password || '', pkg.ussd_code || '');
          if (isUssdMalformed(code).malformed) throw new Error('Delivery template invalid');
          const { error } = await admin.from('delivery_queue').insert({
            order_id: order.id, provider_name: slug, ussd_code: code, receiver_phone: receiver, package_code: pkg.ussd_code,
            pin_code: flow.pinCode, status: scheduledFor ? 'scheduled' : 'pending', scheduled_at: scheduledFor || new Date().toISOString(),
          });
          if (error) throw error;
        }
      }
    }
    if (amtelEnabled) {
      const { error } = await admin.rpc('enqueue_amtel_delivery', { p_order_id: order.id });
      if (error) throw error;
    }
    if (isSomlink) {
      // The database locks the order: checkout retries and the dispatcher cannot
      // create duplicate API deliveries. Existing failed attempts are never resent.
      const { error } = await admin.rpc('enqueue_somlink_delivery', { p_order_id: order.id });
      if (error) throw error;
      // The scheduled dispatcher handles this durable queue, including future orders.
    }
    const queued = amtelEnabled ? !!(await admin.from('amtel_delivery_jobs').select('id').eq('order_id', order.id).limit(1).maybeSingle()).data : await hasActiveDelivery(admin, order.id);
    return json({ success: true, payment_approved: true, delivery_queued: queued, order_id: order.id, reference_id: transaction.reference_id });
  } catch {
    // Keep unknown/approved references for safe retry; never auto-fall back to USSD.
    if (transaction?.status === 'approved') return json({ success: true, payment_approved: true, delivery_queued: false,
      order_id: transaction.order_id || undefined, reference_id: transaction.reference_id,
      message: 'Lacagta waa la xaqiijiyey; dirista xirmada adeegga macaamiisha ha hubiyo.' }, 202);
    if (!transaction) return json({ error: 'payment_service_unavailable', error_type: 'general', title: 'Adeegga lacag-bixinta lama heli karo',
      message: 'Codsiga lacag-bixinta lama bilaabin. Sug wax yar, kadib isku day mar kale.', safe_to_retry: true }, 500);
    return json({ error: 'payment_status_unknown', message: unknownMessage, safe_to_retry: false }, 500);
  }
});
