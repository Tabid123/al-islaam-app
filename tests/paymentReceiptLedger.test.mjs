import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';
import { isManuallyApproved, formatApprovalTime } from '../src/lib/orderApproval.ts';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const edge = read('supabase/functions/process-payment-receipt/index.ts');
const ledger = read('src/lib/paymentReceiptLedger.ts');
const extract = (source, from, to) => source.slice(source.indexOf(from), source.indexOf(to));
const ref = vm.runInNewContext(stripTypeScriptTypes(extract(edge, 'function extractTransactionReference(', 'async function buildStableReceiptTxId(')) + '\nextractTransactionReference');
const { receiptStatus, summarizeReceipts } = vm.runInNewContext(stripTypeScriptTypes(extract(ledger, 'export function receiptStatus(', '// No status filter').replaceAll('export function', 'function')) + '\n({receiptStatus, summarizeReceipts})');

const delivered = { id: 'order-1', delivery_status: 'delivered', status: 'completed' };
const row = (id, status, order = null, amount = 0.10) => ({ id, tx_id: id, amount, status, order });

test('full and truncated eDahab SMS share the complete transaction reference', () => {
  const text = '0.1 Dollar Ayaad ka Heshay CUSTOMER (622000000). Tix: PP261225.2246.1234. Haraagaagu waa: 17.6 Dollar.';
  assert.equal(ref(text + ' [eDahab '), ref(text + ' [eDahab Service-Dollar] additional info'));
  assert.equal(ref(text), 'edahab-sms:PP261225.2246.1234');
  assert.notEqual(ref(text), ref(text.replace('.1234.', '.12345.')));
  assert.equal(ref('Lacag ayaad heshay'), null);
});

test('duplicate audit copy does not become delivered or inflate accounting totals', () => {
  const genuine = row('receipt-1', 'matched', delivered);
  const duplicate = row('receipt-2', 'duplicate', delivered);
  const pending = row('receipt-3', 'pending');
  assert.equal(receiptStatus(genuine), 'delivered');
  assert.equal(receiptStatus(duplicate), 'duplicate');
  assert.equal(receiptStatus(pending), 'pending');
  const summary = summarizeReceipts([genuine, duplicate, pending]);
  assert.equal(summary.total, 2);
  assert.equal(summary.amount, 0.2);
  assert.equal(summary.counts.delivered, 1);
  assert.equal(summary.counts.duplicate, 1);
  assert.equal(summary.pending, 1);
});

test('stale linked pending uses the order status, while genuine unlinked pending stays pending', () => {
  assert.equal(receiptStatus(row('receipt-4', 'pending', delivered)), 'delivered');
  assert.equal(receiptStatus(row('receipt-5', 'pending')), 'pending');
  assert.equal(receiptStatus(row('receipt-6', 'pending', {...delivered, delivery_status: 'failed'})), 'failed');
});


test('manual approval is shown distinctly from automatic delivery without changing the ledger', () => {
  const approved = { ...delivered, manual_action_type: 'approved', manual_action_at: '2026-12-25T19:52:08Z', manual_action_email: 'admin@example.invalid', manual_action_note: 'Verified manually' };
  assert.equal(isManuallyApproved(approved), true);
  assert.equal(isManuallyApproved(delivered), false);
  assert.equal(isManuallyApproved({...approved, delivery_status: 'failed'}), false);
  assert.equal(isManuallyApproved({...approved, delivery_status: 'processing'}), false);
  assert.equal(isManuallyApproved({...approved, status: 'cancelled'}), false);
  assert.equal(isManuallyApproved({...delivered, is_financial: false}), false);
  assert.equal(isManuallyApproved({...delivered, accounting_excluded: true}), true);
  assert.equal(isManuallyApproved({...delivered, payment_source: 'offline_unmatched_approved_excluded'}), true);
  assert.equal(isManuallyApproved(null), false);
  const rows = [row('receipt-1', 'matched', approved), row('receipt-2', 'matched', delivered), row('receipt-3', 'duplicate', approved)];
  const summary = summarizeReceipts(rows);
  assert.equal(summary.counts.delivered, 2);
  assert.equal(summary.counts.duplicate, 1);
  assert.equal(summary.total, 2);
  assert.equal(summary.pending, 0);
  assert.equal(summary.amount, 0.2);
  assert.equal(rows.filter(r => receiptStatus(r) === 'delivered' && isManuallyApproved(r.order)).length, 1);
});

test('approval time uses Mogadishu time and does not invent missing audit details', () => {
  const formatted = formatApprovalTime('2026-12-25T19:52:08Z');
  assert.match(formatted, /25 Dec 2026/);
  assert.match(formatted, /10:52:08/);
  assert.match(formatted, /pm/i);
  assert.equal(formatApprovalTime(null), '—');
  assert.equal(formatApprovalTime('invalid'), '—');
});

test('linked order is authoritative for all lifecycle statuses and the Failed filter group', () => {
  const statuses = ['failed', 'timeout', 'verification_required', 'processing', 'pending', 'delivered'];
  const rows = statuses.map((state, i) => row('linked-' + i, 'pending', {...delivered, delivery_status: state}));
  for (let i = 0; i < statuses.length; i++) assert.equal(receiptStatus(rows[i]), statuses[i]);
  assert.equal(receiptStatus(row('old-failure', 'failed', {...delivered, delivery_status: 'processing'})), 'processing');
  assert.equal(receiptStatus(row('duplicate', 'duplicate', delivered)), 'duplicate');
  assert.equal(summarizeReceipts(rows).failed, 2);
  assert.equal(summarizeReceipts(rows).pending, 3);
});
