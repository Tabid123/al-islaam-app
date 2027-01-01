export type OrderSource = 'online' | 'offline' | 'autotop' | 'manual' | 'unknown';
export type OrderSourceFilter = 'all' | OrderSource;

// Use the stored origin, rather than treating every unrecognized transaction as online.
export function classifyOrderSource(paymentSource?: string | null, receiptKind?: string): OrderSource {
  const source = (paymentSource || '').trim().toLowerCase();
  if (source.includes('auto_top') || source.includes('autotop')) return 'autotop';
  if (source.startsWith('manual')) return 'manual';
  if (/offline|sms/.test(source)) return 'offline';
  if (/online|waafi|edahab_api|bank/.test(source)) return 'online';
  if (!source && receiptKind === 'receipt') return 'offline';
  if (!source && ['waafipay', 'edahab_api', 'bank'].includes(receiptKind || '')) return 'online';
  return 'unknown';
}
export const orderSourceOptions = ['all', 'online', 'offline', 'autotop', 'manual'] as const;
export const orderSourceLabels: Record<OrderSource, string> = {
  online: 'Online', offline: 'Offline', autotop: 'AutoTop', manual: 'Manual', unknown: '—',
};
