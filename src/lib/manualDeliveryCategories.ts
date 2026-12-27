export const UNCATEGORIZED_CATEGORY = '__uncategorized__';

export interface ManualDeliveryCategory {
  id: string;
  category_name: string;
}

interface CategorizedPackage {
  category_id: string | null;
}

/** Only show categories used by the selected provider's available packages. */
export function getManualDeliveryCategories(
  packages: readonly CategorizedPackage[],
  categories: readonly ManualDeliveryCategory[],
): ManualDeliveryCategory[] {
  const used = new Set(packages.map(pkg => pkg.category_id));
  const result = categories.filter(category => used.has(category.id));
  const known = new Set(result.map(category => category.id));
  if (packages.some(pkg => !pkg.category_id || !known.has(pkg.category_id))) {
    result.push({ id: UNCATEGORIZED_CATEGORY, category_name: 'Uncategorized' });
  }
  return result;
}

/** An empty or stale category selection must never expose all packages. */
export function filterManualDeliveryPackages<T extends CategorizedPackage>(
  packages: readonly T[],
  categories: readonly ManualDeliveryCategory[],
  categoryId: string,
): T[] {
  if (!categoryId || !categories.some(category => category.id === categoryId)) return [];
  if (categoryId === UNCATEGORIZED_CATEGORY) {
    const known = new Set(categories.filter(category => category.id !== UNCATEGORIZED_CATEGORY).map(category => category.id));
    return packages.filter(pkg => !pkg.category_id || !known.has(pkg.category_id));
  }
  return packages.filter(pkg => pkg.category_id === categoryId);
}
