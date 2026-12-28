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
  if (!res.ok) throw new Error(`Management API ${res.status} on ${path.split('?')[0]}`);
  return res.json();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const admin = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    // Caller must be a signed-in admin with manage_settings (or legacy
    // full access / super_admin), matching the admin page permission.
    const authHeader = req.headers.get('Authorization') || '';
    const { data: userData, error: userErr } = await admin.auth.getUser(
      authHeader.replace('Bearer ', ''),
    );
    if (userErr || !userData?.user) return json({ error: 'unauthorized' }, 401);
    const uid = userData.user.id;
    // NOTE: admin roles live in public.user_roles — there is no
    // public.profiles table in Al-Islaam (live correction 2026-12-28).
    const { data: roles, error: rolesErr } = await admin.from('user_roles').select('role').eq('user_id', uid);
    if (rolesErr) return json({ error: `user_roles: ${rolesErr.message}` }, 500);
    const roleList = (roles || []).map((r: any) => r.role);
    if (!roleList.length) return json({ error: 'forbidden' }, 403);
    if (!roleList.includes('super_admin')) {
      const { data: perms } = await admin
        .from('admin_permissions').select('permission_key').eq('user_id', uid);
      const keys = (perms || []).map((p: any) => p.permission_key);
      if (keys.length && !keys.includes('manage_settings')) {
        return json({ error: 'forbidden' }, 403);
      }
    }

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

    const token = Deno.env.get('SUPABASE_MANAGEMENT_TOKEN') ?? Deno.env.get('SUPABASE MANAGEMENT TOKEN');
    const orgSlug = Deno.env.get('SUPABASE_ORG_SLUG') ?? Deno.env.get('SUPABASE ORG SLUG');
    if (token) {
      const mgmt: Record<string, unknown> = { token_required: false };
      const settle = async (key: string, p: Promise<unknown>) => {
        try { mgmt[key] = await p; } catch (e) { mgmt[key] = { error: String(e) }; }
      };
      await Promise.all([
        settle('api_counts_1day', management(
          `/v1/projects/${PROJECT_REF}/analytics/endpoints/usage.api-counts?interval=1day`, token)),
        settle('functions', management(`/v1/projects/${PROJECT_REF}/functions`, token)),
        ...(orgSlug ? [
          settle('egress', management(
            `/v2/organizations/${orgSlug}/usage/meters/egress?start_at=${new Date(Date.now() - 30 * 864e5).toISOString()}&end_at=${new Date().toISOString()}&bucket=day`, token)),
          settle('function_invocations', management(
            `/v2/organizations/${orgSlug}/usage/meters/function_invocations?start_at=${new Date(Date.now() - 30 * 864e5).toISOString()}&end_at=${new Date().toISOString()}&bucket=day`, token)),
          settle('realtime_messages', management(
            `/v2/organizations/${orgSlug}/usage/meters/realtime_message_count?start_at=${new Date(Date.now() - 30 * 864e5).toISOString()}&end_at=${new Date().toISOString()}&bucket=day`, token)),
          // Free-plan progress bars: dadka galay bishan + kaydka faylasha.
          // Haddii meter-ku jirin, error ayaa soo noqda UI-guna "lama helin".
          settle('monthly_active_users', management(
            `/v2/organizations/${orgSlug}/usage/meters/monthly_active_users?start_at=${new Date(Date.now() - 30 * 864e5).toISOString()}&end_at=${new Date().toISOString()}&bucket=day`, token)),
          settle('storage_size', management(
            `/v2/organizations/${orgSlug}/usage/meters/storage_size?start_at=${new Date(Date.now() - 30 * 864e5).toISOString()}&end_at=${new Date().toISOString()}&bucket=day`, token)),
        ] : []),
      ]);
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
