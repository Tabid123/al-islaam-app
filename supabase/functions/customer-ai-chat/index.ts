import { answerChat, parseChatBody, type CatalogPackage } from './chat.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-retry-count, traceparent, tracestate, baggage',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
type Provider = { id: string; provider_name: string; is_active: boolean };
type Category = { id: string; category_name: string; is_active: boolean };
type Package = {
  category_id: string; package_name: string; data_amount: string; validity_days: string;
  selling_price: number; is_active: boolean; is_ussd_only: boolean; is_discovery_root: boolean;
};

async function rpc<T>(name: string, args: Record<string, unknown> = {}): Promise<T[]> {
  const url = Deno.env.get('SUPABASE_URL');
  // Anonymous catalog RPCs are specifically granted to guests. Never use the
  // service-role key here, or expose internal pricing/delivery data.
  const key = Deno.env.get('SUPABASE_ANON_KEY');
  if (!url || !key) throw new Error('Catalog configuration missing');
  const response = await fetch(url + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(args), signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error('Catalog RPC unavailable: ' + name + ' ' + response.status);
  const result = await response.json();
  if (!Array.isArray(result)) throw new Error('Invalid catalog response');
  return result as T[];
}

const names: Record<string, string> = { HORMUUD: 'Hormuud', SOMNET: 'Somnet', SOMTEL: 'Somtel', AMTEL: 'Amtel', SOMLINK: 'Somlink' };
let cached: { providers: string[]; packages: CatalogPackage[]; expires: number } | undefined;
let pending: Promise<NonNullable<typeof cached>> | undefined;

async function getCatalog() {
  if (cached && cached.expires > Date.now()) return cached;
  if (pending) return pending;
  pending = (async () => {
    const active = (await rpc<Provider>('get_active_providers')).filter(p => p.is_active && names[p.provider_name.trim().toUpperCase()]);
    const providers = active.map(p => names[p.provider_name.trim().toUpperCase()]);
    const groups = await Promise.all(active.map(async p => {
      const provider = names[p.provider_name.trim().toUpperCase()];
      const [categories, packages] = await Promise.all([
        rpc<Category>('get_active_categories', { p_provider_id: p.id }),
        rpc<Package>('al_catalog', { p_provider_id: p.id }),
      ]);
      const categoryNames = new Map(categories.filter(c => c.is_active).map(c => [c.id, c.category_name.trim()]));
      return packages.filter(x => x.is_active && !x.is_ussd_only && !x.is_discovery_root && categoryNames.has(x.category_id) && Number.isFinite(Number(x.selling_price)) && Number(x.selling_price) > 0)
        .map(x => ({
          provider, category: categoryNames.get(x.category_id)!,
          name: x.package_name.trim(), details: (x.data_amount ?? '').trim(),
          validity: (x.validity_days ?? '').trim(), price: Number(x.selling_price),
        }));
    }));
    return { providers, packages: groups.flat(), expires: Date.now() + 20_000 };
  })();
  try {
    cached = await pending;
    return cached;
  } finally { pending = undefined; }
}

// Guests use local phone registration rather than Supabase Auth, so this is
// a public, read-only endpoint. The only data accessed is the public catalog.
Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (Number(req.headers.get('content-length') || 0) > 64_000) return json({ error: 'Message too long' }, 413);
  let input;
  try {
    const raw = await req.text();
    if (raw.length > 64_000) return json({ error: 'Message too long' }, 413);
    input = parseChatBody(JSON.parse(raw));
  } catch { return json({ error: 'Invalid request' }, 400); }
  if (!input) return json({ error: 'Invalid message' }, 400);
  try {
    const catalog = await getCatalog();
    return json({ answer: answerChat(input.message, input.history, catalog.packages, catalog.providers) });
  } catch (error) {
    // No chat contents or user identifiers are logged.
    console.error('customer-ai-chat catalog error', error instanceof Error ? error.message : 'Unknown error');
    return json({ answer: 'Waan ka xumahay, qiimaha xirmooyinka hadda ma xaqiijin karo. Fadlan wax yar kadib isku day ama ka eeg bogga shirkadda ee app-ka.' }, 503);
  }
});
