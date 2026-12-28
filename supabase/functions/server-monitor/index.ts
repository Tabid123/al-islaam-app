// Server Monitor for Al-Islaam admin: Supabase egress, Edge Function
// invocations/errors, API counts, DB size/connections.
//
// Two data sources:
// 1. Database stats via server_monitor_db_stats() RPC (service role) —
//    always available, near real-time.
// 2. Supabase Management API (api.supabase.com) — egress / usage meters,
//    function combined stats, logs. Needs a Personal Access Token
//    (sbp_...) stored ONLY as an edge-function secret:
//      SUPABASE_MANAGEMENT_TOKEN  (scoped read-only: Usage analytics,
//                                  Logs, Edge Functions, Project settings)
//      SUPABASE_ORG_SLUG          (organization slug, for usage meters)
//    The token is never sent to the browser. Without it, the DB section
//    still works and the usage section reports token_required.
//
// There is no streaming API: the admin page polls this function every
// 30s; Management analytics are cached here for 60s (30 req/min limit).
import { createClient } from 'npm:@supabase/supabase-js@2';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const PROJECT_REF = 'iwdtpouuxbzqhcqhujfv';

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

let cache: { at: number; data: unknown } | null = null;

async function management(path: string, token: string) {
  const res = await fetch(`https://api.supabase.com${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    // Surface Supabase's own reason (e.g. missing_permissions:
    // billing_read / organization_admin_read / analytics_usage_read)
    // instead of a bare 403, so the admin/logs show what to fix.
    const body = (await res.text()).slice(0, 300);
    throw new Error(`Management API ${res.status} on ${path.split('?')[0]}: ${body}`);
  }
  return res.json();
}

// Usage meters (Alpha): GET /v2/organizations/{slug}/usage/meters/{meter}
// Docs: start_at + end_at are REQUIRED (ISO 8601, <=60 days); there is
// no `bucket` parameter. project_refs restricts to this project —
// required when the token/member only has project-level access, and
// harmless for org/legacy tokens. Meter ids come from the public
// catalog (/v2/public/usage-meter-catalog); resolve them dynamically
// because guessed ids (realtime_message_count) returned 400.
const METER_FALLBACK: Record<string, string> = {
  egress: 'egress',
  function_invocations: 'function_invocations',
  realtime_messages: 'realtime_messages',
  monthly_active_users: 'monthly_active_users',
  storage_size: 'storage_size',
};
function pickMeter(catalog: any[], key: string): string {
  const rows = catalog.map((m) => ({
    id: String(m?.id ?? ''),
    name: String(m?.attributes?.display_name ?? '').toLowerCase(),
    service: String(m?.attributes?.service ?? ''),
  })).filter((m) => m.id);
  const has = (m: any, ...words: string[]) =>
    words.every((w) => m.id.includes(w) || m.name.includes(w));
  const find = (fn: (m: any) => boolean) => rows.find(fn)?.id;
  const resolved =
    key === 'egress' ? find((m) => has(m, 'egress') && !has(m, 'cached'))
    : key === 'function_invocations' ? find((m) => has(m, 'function') && has(m, 'invocation'))
    : key === 'realtime_messages' ? find((m) => has(m, 'realtime') && has(m, 'message'))
    : key === 'monthly_active_users' ? find((m) => has(m, 'active') && has(m, 'user'))
    : key === 'storage_size' ? find((m) => m.service === 'storage' && !has(m, 'egress'))
    : undefined;
  return resolved ?? METER_FALLBACK[key] ?? key;
}
// The meter response is summary + buckets split by variant/breakdown
// (Alpha, JSON:API-style data.attributes likely). Extract one total
// for the progress bars: summary first — gauge meters (storage/MAU)
// must not sum buckets; counters sum buckets only as a fallback.
// Variants/breakdown may be arrays OR objects keyed by name, and the
// number may sit under total/quantity/value/amount/usage/bytes/count.
function meterTotal(raw: any, key = ''): number | null {
  const num = (v: any) => (v != null && v !== '' && !isNaN(Number(v)) ? Number(v) : null);
  const direct = (o: any): number | null => {
    if (typeof o === 'number') return o;
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    for (const k of ['total', 'quantity', 'value', 'amount', 'usage', 'bytes', 'count']) {
      const n = num(o[k]); if (n != null) return n;
    }
    return null;
  };
  const sumParts = (parts: any): number | null => {
    const list = Array.isArray(parts) ? parts
      : parts && typeof parts === 'object' ? Object.values(parts) : [];
    let sum = 0, seen = false;
    for (const p of list) {
      const n = direct(p) ?? sumParts(p?.breakdown) ?? sumParts(p?.variants);
      if (n != null) { sum += n; seen = true; }
    }
    return seen ? sum : null;
  };
  const fromSummary = (o: any): number | null =>
    direct(o) ?? sumParts(o?.variants) ?? sumParts(o?.breakdown)
    ?? (Array.isArray(o) ? sumParts(o) : null);
  const attrs = raw?.data?.attributes ?? raw?.attributes ?? raw?.data ?? raw;
  const summary = fromSummary(attrs?.summary) ?? fromSummary(raw?.summary);
  if (summary != null) return summary;
  const buckets = attrs?.buckets ?? raw?.buckets;
  if (Array.isArray(buckets) && buckets.length) {
    const vals = buckets.map((b: any) =>
      direct(b) ?? sumParts(b?.variants) ?? sumParts(b?.breakdown)).filter((n: any) => n != null);
    if (vals.length) {
      // Gauge meters: latest bucket is cycle-to-date, summing double-counts.
      return key === 'storage_size' || key === 'monthly_active_users'
        ? vals[vals.length - 1]
        : vals.reduce((a: number, b: number) => a + b, 0);
    }
  }
  return direct(attrs) ?? direct(raw);
}
const shapeKeys = (raw: any) => {
  const attrs = raw?.data?.attributes ?? raw?.attributes ?? raw?.data ?? raw;
  const keys = (o: any) => o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).slice(0, 12) : [];
  return { top: keys(raw), attributes: keys(attrs), summary: keys(attrs?.summary) };
};
async function usageMeter(slug: string, meter: string, token: string, key = '') {
  const start = new Date(Date.now() - 30 * 864e5).toISOString();
  const end = new Date().toISOString();
  const q = `start_at=${encodeURIComponent(start)}&end_at=${encodeURIComponent(end)}`
    + `&project_refs=${PROJECT_REF}`;
  const raw = await management(
    `/v2/organizations/${encodeURIComponent(slug)}/usage/meters/${encodeURIComponent(meter)}?${q}`,
    token);
  const total = meterTotal(raw, key);
  // No total: say so + show response keys, so the admin Faahfaahin
  // section displays the real reason instead of "lama helin wali".
  const diag = total != null ? { total }
    : { error: `Meter ${meter}: jawaabtii waa timid laakiin tiro lama helin (parse)`, shape: shapeKeys(raw) };
  return (raw && typeof raw === 'object' && !Array.isArray(raw))
    ? { ...raw, meter, ...diag }
    : { meter, data: raw, ...diag };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Caller must be a signed-in admin (public.is_admin()).
    const authHeader = req.headers.get('Authorization') || '';
    const { data: userData, error: userErr } = await admin.auth.getUser(
      authHeader.replace('Bearer ', ''),
    );
    if (userErr || !userData?.user) return json({ error: 'unauthorized' }, 401);
    // Admin check via public.is_admin() as the caller (live correction
    // 2026-12-28): a user client carrying the caller's JWT, so
    // auth.uid() inside is_admin() is the signed-in admin.
    const userClient = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authHeader } },
    });
    const { data: isAdmin, error: adminErr } = await userClient.rpc('is_admin');
    if (adminErr) return json({ error: `is_admin: ${adminErr.message}` }, 500);
    if (!isAdmin) return json({ error: 'forbidden' }, 403);

    if (cache && Date.now() - cache.at < 60_000) return json(cache.data);

    const { data: dbRaw, error: dbErr } = await admin.rpc('server_monitor_db_stats');
    const db = Array.isArray(dbRaw) ? dbRaw[0] : dbRaw;
    const database = dbErr ? { error: dbErr.message } : db;
    const result: Record<string, unknown> = {
      fetched_at: new Date().toISOString(),
      project_ref: PROJECT_REF,
      database,
      db: database,
      management: { token_required: true },
    };

    const token = (Deno.env.get('SUPABASE_MANAGEMENT_TOKEN') ?? Deno.env.get('SUPABASE MANAGEMENT TOKEN'))?.trim();
    const orgSlug = (Deno.env.get('SUPABASE_ORG_SLUG') ?? Deno.env.get('SUPABASE ORG SLUG'))?.trim().toLowerCase();
    if (token) {
      const mgmt: Record<string, unknown> = { token_required: false };
      const settle = async (key: string, p: Promise<unknown>) => {
        try { mgmt[key] = await p; } catch (e) { mgmt[key] = { error: String(e) }; }
      };
      await Promise.all([
        settle('api_counts_1day', management(
          `/v1/projects/${PROJECT_REF}/analytics/endpoints/usage.api-counts?interval=1day`, token)),
        settle('functions', management(`/v1/projects/${PROJECT_REF}/functions`, token)),
        ...(orgSlug ? [] : []),
      ]);
      if (orgSlug) {
        let catalog: any[] = [];
        try {
          const cat = await management('/v2/public/usage-meter-catalog', token);
          catalog = Array.isArray(cat?.data) ? cat.data : [];
        } catch (e) { mgmt.catalog_error = String(e); }
        await Promise.all(Object.keys(METER_FALLBACK).map((key) =>
          settle(key, usageMeter(orgSlug, pickMeter(catalog, key), token, key))));
      }
      // Per-function invocations/errors (combined stats), capped list.
      const fns = Array.isArray(mgmt.functions) ? (mgmt.functions as any[]).slice(0, 20) : [];
      mgmt.function_stats = await Promise.all(fns.map(async (f) => {
        try {
          const stats = await management(
            `/v1/projects/${PROJECT_REF}/analytics/endpoints/functions.combined-stats?interval=1day&function_id=${f.id}`, token);
          return { slug: f.slug, name: f.name, status: f.status, version: f.version, stats };
        } catch (e) {
          return { slug: f.slug, name: f.name, status: f.status, version: f.version, error: String(e) };
        }
      }));
      result.management = mgmt;
    }

    cache = { at: Date.now(), data: result };
    return json(result);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
