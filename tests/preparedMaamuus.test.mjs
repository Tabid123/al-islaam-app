import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPreparedMaamuusDelivery } from '../src/lib/preparedMaamuus.ts';

const pkg = {
  id: 'maamuus-package', ussd_code: '*212*', is_discovery_root: true,
  menu1: 'Data iyo Kuhadal', menu2: '$0.6=Internet iyo kuhadal aan xadidneyn 24 Saac', sim_password: null,
};
const generic = { package_id: null, code_template: '*729*{receiver_phone}*{cost_price}*{sim_password}#', sim_password: '1234' };

test('Maamuus package menus beat the category *729* template and PIN', () => {
  assert.deepEqual(buildPreparedMaamuusDelivery(pkg, '252619876543', generic), {
    ussdCode: '*212*619876543#|Data iyo Kuhadal,$0.6=Internet iyo kuhadal aan xadidneyn 24 Saac',
    pinCode: null,
  });
});
test('package-specific non-Maamuus instruction cannot override Maamuus code', () => {
  assert.equal(buildPreparedMaamuusDelivery(pkg, '0619876543', { ...generic, package_id: pkg.id }).ussdCode,
    '*212*619876543#|Data iyo Kuhadal,$0.6=Internet iyo kuhadal aan xadidneyn 24 Saac');
});
test('prepared non-discovery package may use a package-linked Maamuus menu and PIN', () => {
  const prepared = { ...pkg, is_discovery_root: false, menu1: null, menu2: null };
  const instruction = { package_id: pkg.id, code_template: '*212*|Menu 1,Menu 2', sim_password: '1234' };
  assert.deepEqual(buildPreparedMaamuusDelivery(prepared, '+252619876543', instruction),
    { ussdCode: '*212*619876543#|Menu 1,Menu 2', pinCode: '1234' });
});
test('package menus and PIN override a stale linked Maamuus template', () => {
  const delivery = buildPreparedMaamuusDelivery({ ...pkg, sim_password: '9876' }, '619876543', {
    package_id: pkg.id, code_template: '*212*{receiver_phone}#|Old,Wrong', sim_password: '1234',
  });
  assert.equal(delivery.pinCode, '9876');
  assert.match(delivery.ussdCode, /Data iyo Kuhadal/);
});
test('incomplete discovery flow is blocked instead of falling back to a generic code', () => {
  assert.throws(() => buildPreparedMaamuusDelivery({ ...pkg, menu2: null }, '619876543', generic), /Menu 1 iyo Menu 2/);
  assert.throws(() => buildPreparedMaamuusDelivery(pkg, '123', generic), /lambar qaataha/);
});
test('ordinary package retains existing delivery instruction routing', () => {
  assert.equal(buildPreparedMaamuusDelivery({ id: 'regular', ussd_code: '*729*' }, '619876543', generic), null);
});
