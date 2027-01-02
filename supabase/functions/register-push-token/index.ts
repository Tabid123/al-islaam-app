import { createClient } from "npm:@supabase/supabase-js@2.95.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" },
  });

// Registers the FCM token the native app exposes to the web layer
// (localStorage al_islaam_fcm_token). Tokens are stored server-side only;
// anon/authenticated roles have no table access (see migration).
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  try {
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return reply({ error: "Server configuration unavailable" }, 500);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    const body = await req.json().catch(() => null);
    const token = typeof body?.token === "string" ? body.token.trim() : "";
    const platform = ["android", "ios", "web"].includes(body?.platform) ? body.platform : "android";
    if (token.length < 20 || token.length > 4096 || /\s/.test(token)) {
      return reply({ error: "Token sax ma aha" }, 400);
    }

    // Optional: link the device to the signed-in user when a session exists.
    let userId: string | null = null;
    const authToken = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (authToken) {
      const { data } = await db.auth.getUser(authToken);
      userId = data.user?.id ?? null;
    }

    const now = new Date().toISOString();
    const { error } = await db.from("push_device_tokens").upsert(
      { token, platform, user_id: userId, last_seen_at: now, updated_at: now },
      { onConflict: "token" },
    );
    if (error) return reply({ error: "Token-ka lama kaydin" }, 500);
    return reply({ success: true });
  } catch {
    return reply({ error: "Server request failed" }, 500);
  }
});
