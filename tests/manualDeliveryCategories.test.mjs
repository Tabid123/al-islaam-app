import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getManualDeliveryCategories, filterManualDeliveryPackages, UNCATEGORIZED_CATEGORY } from '../src/lib/manualDeliveryCategories.ts';

const categories = [
  { id: 'data', category_name: 'Unlimited Data' },
  { id: 'voice', category_name: 'Voice' },
  { id: 'another-provider', category_name: 'Other network' },
];
const packages = [
  { id: 'one', category_id: 'data' },
  { id: 'two', category_id: 'voice' },
  { id: 'three', category_id: 'data' },
  { id: 'four', category_id: null },
  { id: 'five', category_id: 'missing' },
];

test('only categories with available packages are shown in configured order', () => {
  const result = getManualDeliveryCategories(packages, categories);
  assert.deepEqual(result.map(c => c.id), ['data', 'voice', UNCATEGORIZED_CATEGORY]);
});

test('only packages in the selected category are available', () => {
  const result = getManualDeliveryCategories(packages, categories);
  assert.deepEqual(filterManualDeliveryPackages(packages, result, 'data').map(p => p.id), ['one', 'three']);
  assert.deepEqual(filterManualDeliveryPackages(packages, result, 'voice').map(p => p.id), ['two']);
});

test('uncategorized and missing category packages remain accessible to manual staff', () => {
  const result = getManualDeliveryCategories(packages, categories);
  assert.deepEqual(filterManualDeliveryPackages(packages, result, UNCATEGORIZED_CATEGORY).map(p => p.id), ['four', 'five']);
});

test('no category, stale category, or an empty provider never returns packages', () => {
  const result = getManualDeliveryCategories(packages, categories);
  for (const id of ['', 'another-provider', 'missing']) assert.deepEqual(filterManualDeliveryPackages(packages, result, id), []);
  assert.deepEqual(getManualDeliveryCategories([], categories), []);
});

test('manual delivery dialog uses the selected provider, category and package for both delivery modes', () => {
  const form = readFileSync(new URL('../src/components/admin/AddManualDeliveryDialog.tsx', import.meta.url), 'utf8');
  assert.ok(form.indexOf('{/* Provider Selection */}') < form.indexOf('{/* Category Selection */}'));
  assert.ok(form.indexOf('{/* Category Selection */}') < form.indexOf('{/* Package Selection */}'));
  assert.match(form, /\.eq\('provider_id', selectedProviderId\)/);
  assert.match(form, /\.in\('id', categoryIds\)/);
  assert.match(form, /setSelectedCategoryId\(''\);\s*setCatalogProviderId\(''\);\s*clearPackageSelection\(\)/);
  assert.match(form, /setSelectedCategoryId\(id\);\s*clearPackageSelection\(\)/);
  assert.match(form, /filteredPackages\.map/);
  assert.match(form, /const selectedPackage = filteredPackages\.find/);
  assert.match(form, /bundleRulesForPackageId === selectedPackageId/);
  assert.match(form, /!catalogReady \|\| !selectedCategoryId \|\| !bundleRulesReady/);
});
