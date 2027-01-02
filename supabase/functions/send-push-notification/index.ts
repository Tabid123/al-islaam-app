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

const FIREBASE_PROJECT_ID = "al-islaam-data";

// --- Google OAuth2 from the Firebase service account (FCM HTTP v1) ---
function b64url(data: Uint8Array | string): string {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function googleAccessToken(serviceAccount: any): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(JSON.stringify({
    iss: serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  }));
  const pem = String(serviceAccount.private_key || "")
    .replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "")
    .replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "pkcs8", der,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false, ["sign"],
  );
  const sig = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(`${header}.${claims}`)),
  );
  const jwt = `${header}.${claims}.${b64url(sig)}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error("Firebase auth failed");
  return data.access_token as string;
}

async function sendOne(accessToken: string, token: string, title: string, message: string) {
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/messages:send`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          token,
          notification: { title, body: message },
          data: { url: "https://alislaam.app/" },
          android: {
            priority: "HIGH",
            notification: {
              channel_id: "al_islaam_default",
              color: "#008000",
              click_action: "OPEN_APP",
            },
          },
        },
      }),
    },
  );
  if (res.ok) return { ok: true, invalid: false };
  const data = await res.json().catch(() => ({}));
  const status = data?.error?.status || "";
  const details = JSON.stringify(data?.error?.details || []);
  const invalid =
    status === "UNREGISTERED" ||
    details.includes("UNREGISTERED") ||
    (status === "INVALID_ARGUMENT" && details.includes("registration-token-not-registered"));
  return { ok: false, invalid };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);
  try {
    const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) return reply({ error: "Login required" }, 401);
    const url = Deno.env.get("SUPABASE_URL");
    const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if (!url || !key) return reply({ error: "Server configuration unavailable" }, 500);
    const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

    const { data: auth, error: authError } = await db.auth.getUser(token);
    if (authError || !auth.user) return reply({ error: "Login required" }, 401);
    const { data: roles, error: roleError } = await db
      .from("user_roles").select("role").eq("user_id", auth.user.id);
    if (roleError) return reply({ error: "Could not verify admin role" }, 500);
    const superAdmin = roles?.some((r) => r.role === "super_admin") === true;
    const admin = roles?.some((r) => r.role === "admin") === true;
    if (!superAdmin && !admin) return reply({ error: "Not authorized" }, 403);
    const { data: rows, error: permError } = await db
      .from("admin_permissions").select("permission_key").eq("user_id", auth.user.id);
    if (permError) return reply({ error: "Could not verify permissions" }, 500);
    const own = new Set((rows || []).map((r) => r.permission_key));
    const full = superAdmin || own.size === 0; // legacy full-access rule, as in other admin functions
    if (!full && !own.has("manage_settings")) return reply({ error: "Not authorized" }, 403);

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return reply({ error: "Invalid request" }, 400);

    if (body.action === "status") {
      const { count, error: countError } = await db
        .from("push_device_tokens").select("id", { count: "exact", head: true });
      if (countError) return reply({ error: "Devices lama helin. Migration-ka ma la run-gareeyay?" }, 500);
      const { data: history, error: histError } = await db
        .from("push_notification_history")
        .select("id,title,message,mode,success_count,failure_count,created_at")
        .order("created_at", { ascending: false }).limit(50);
      if (histError) return reply({ error: "Taariikhda lama helin" }, 500);
      return reply({ device_count: count ?? 0, history: history || [] });
    }

    const mode = body.mode === "test" ? "test" : body.mode === "all" ? "all" : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const message = typeof body.message === "string" ? body.message.trim() : "";
    if (!mode) return reply({ error: "Mode sax ma aha" }, 400);
    if (!title || title.length > 120) return reply({ error: "Cinwaanku waa inuu 1-120 xaraf noqdaa" }, 400);
    if (!message || message.length > 1000) return reply({ error: "Fariintu waa inay 1-1000 xaraf noqdaa" }, 400);

    const secret = Deno.env.get("FIREBASE_SERVICE_ACCOUNT_JSON");
    if (!secret) {
      return reply({ error: "FIREBASE_SERVICE_ACCOUNT_JSON secret-ka Supabase kuma jiro wali" }, 500);
    }
    let serviceAccount: any;
    try { serviceAccount = JSON.parse(secret); } catch {
      return reply({ error: "FIREBASE_SERVICE_ACCOUNT_JSON sax ma aha" }, 500);
    }
    if (serviceAccount.project_id !== FIREBASE_PROJECT_ID) {
      return reply({ error: "Firebase secret-ku project kale ayuu yahay, al-islaam-data ma aha" }, 500);
    }

    // test = most recently seen device only; all = every registered device.
    const query = db.from("push_device_tokens")
      .select("id,token").order("last_seen_at", { ascending: false });
    const { data: devices, error: devError } = mode === "test" ? await query.limit(1) : await query.limit(5000);
    if (devError) return reply({ error: "Devices lama helin. Migration-ka ma la run-gareeyay?" }, 500);
    if (!devices?.length) {
      await db.from("push_notification_history").insert({
        title, message, mode, sent_by: auth.user.id, success_count: 0, failure_count: 0,
      });
      return reply({ error: "Device diiwaan gashan ma jiro wali. App-ka fur oo notification oggolow, kadib isku day.", success_count: 0, failure_count: 0, device_count: 0 }, 400);
    }

    const accessToken = await googleAccessToken(serviceAccount);
    let success = 0, failure = 0;
    const invalidIds: string[] = [];
    for (let i = 0; i < devices.length; i += 20) {
      const batch = devices.slice(i, i + 20);
      const results = await Promise.all(
        batch.map((d) => sendOne(accessToken, d.token, title, message).catch(() => ({ ok: false, invalid: false }))),
      );
      results.forEach((r, idx) => {
        if (r.ok) success++; else { failure++; if (r.invalid) invalidIds.push(batch[idx].id); }
      });
    }
    if (invalidIds.length) {
      await db.from("push_device_tokens").delete().in("id", invalidIds);
    }
    await db.from("push_notification_history").insert({
      title, message, mode, sent_by: auth.user.id,
      success_count: success, failure_count: failure,
    });
    return reply({ success: failure === 0, mode, success_count: success, failure_count: failure, device_count: devices.length });
  } catch (e) {
    return reply({ error: e instanceof Error ? e.message : "Server request failed" }, 500);
  }
});
