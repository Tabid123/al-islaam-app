import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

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
