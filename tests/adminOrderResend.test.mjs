import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canResendOrder, resendNeedsExtraConfirmation } from '../src/lib/adminOrderResend.ts';
import { classifyOrderSource, orderSourceOptions } from '../src/lib/orderSource.ts';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('all four stored order origins have a consistent label and filter', () => {
  const sources = {
    auto_topup: 'autotop', manual: 'manual', manual_admin: 'manual',
    sms_offline: 'offline', offline_unmatched_retry: 'offline',
    ussd_online: 'online', waafipay: 'online', edahab_api: 'online',
  };
  for (const [raw, mapped] of Object.entries(sources)) assert.equal(classifyOrderSource(raw), mapped);
  assert.equal(classifyOrderSource(null, 'bank'), 'online');
  assert.equal(classifyOrderSource(null, 'receipt'), 'offline');
  assert.equal(classifyOrderSource('unknown-source'), 'unknown');
  assert.deepEqual(orderSourceOptions, ['all', 'online', 'offline', 'autotop', 'manual']);
});

test('resend is offered for paid terminal orders but never active, cancelled or unpaid orders', () => {
  const base = { id: 'order', status: 'completed', receiver_phone: '610000000' };
  for (const delivery_status of ['failed', 'delivered', 'timeout', 'verification_required', 'error']) {
    assert.equal(canResendOrder({...base, delivery_status}), true);
  }
  for (const delivery_status of ['pending', 'queued', 'processing', 'scheduled', 'cancelled']) {
    assert.equal(canResendOrder({...base, delivery_status}), false);
  }
  for (const status of ['cancelled', 'pending', 'pending_payment', 'unpaid']) {
    assert.equal(canResendOrder({...base, delivery_status: 'delivered', status}), false);
  }
  assert.equal(resendNeedsExtraConfirmation('delivered'), true);
  assert.equal(resendNeedsExtraConfirmation('timeout'), true);
  assert.equal(resendNeedsExtraConfirmation('verification_required'), true);
  assert.equal(resendNeedsExtraConfirmation('failed'), false);
});

test('order tabs share the same action and the ledger has source, version and audit information', () => {
  for (const path of ['AllTransactionsView', 'AbdiqafarView', 'OrderViews', 'CustomerViews']) {
    const file = read(`src/components/admin/simple/${path}.tsx`);
    assert.match(file, /<OrderButtons /);
    assert.match(file, /orderId=|<OrderRetryAudit /);
  }
  const shared = read('src/components/admin/simple/shared.tsx');
  assert.match(shared, /rpc\('admin_confirmed_resend'/);
  assert.match(shared, /p_expected_updated_at: row.updated_at/);
  assert.match(shared, /count: 'exact'/);
  const ledger = read('src/lib/paymentReceiptLedger.ts');
  assert.match(ledger, /select\('id,payment_source,delivered_at,updated_at'\)/);
});

test('iPhone and manifest reference branded project assets, manual customer field comes first', () => {
  const root = read('src/routes/__root.tsx');
  assert.match(root, /rel: "apple-touch-icon", href: "\/apple-touch-icon\.png\?v=al-islaam-3"/);
  for (const manifest of ['manifest.json','admin-manifest.json']) {
    assert.deepEqual(JSON.parse(read('public/' + manifest)).icons.map(i => i.sizes), ['192x192','512x512']);
  }
  const manual = read('src/components/admin/AddManualDeliveryDialog.tsx');
  assert.ok(manual.indexOf('Numberka Macmiilka (ikhtiyaari)') < manual.indexOf('Numberka Loo Diraha'));
  assert.doesNotMatch(manual, /Numberka Qaataha/);
});

test('confirmed resend checks authorization, order version and active delivery before updating and recording', () => {
  const migration = read('supabase/migrations/20270101145707_admin_confirmed_resend.sql');
  assert.match(migration, /auth.uid\(\) IS NULL OR NOT public.is_admin\(\)/);
  assert.match(migration, /o.updated_at IS DISTINCT FROM p_expected_updated_at/);
  assert.match(migration, /lease_expires_at > stamp/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /INSERT INTO public.admin_order_retry_audit/);
  assert.doesNotMatch(migration, /INSERT INTO public\.(orders|payment_receipts|waafipay_transactions)/);
  assert.match(migration, /REVOKE ALL ON FUNCTION public.admin_confirmed_resend.*FROM PUBLIC,anon/);
});

test('confirmed resend may insert the three original-result fields without granting unrestricted audit writes', () => {
  const migration = read('supabase/migrations/20270101155226_admin_resend_audit_column_grants.sql');
  assert.match(migration, /GRANT INSERT \(previous_status, previous_response, previous_result_at\)\s+ON TABLE public\.admin_order_retry_audit TO authenticated;/);
  assert.doesNotMatch(migration, /GRANT (?:ALL|INSERT\s+ON|UPDATE|DELETE)|DISABLE ROW LEVEL SECURITY|TO anon/);
});
