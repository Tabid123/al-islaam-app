import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {"Content-Type":"application/json"}});
Deno.serve(async (req) => {
 if (req.method !== "POST") return reply({error:"method_not_allowed"},405);
 if (!req.headers.get("authorization")?.startsWith("Bearer ")) return reply({error:"unauthorized"},401);
 let input: Record<string,unknown>;
 try { input = await req.json(); if (!input || typeof input !== "object") throw Error(); } catch { return reply({error:"invalid_json"},400); }
 const queueId = String(input.queue_id ?? "").trim();
 const device = String(input.device_id ?? "").trim();
 const sender = String(input.sender ?? "").trim();
 const body = String(input.sms_body ?? "").trim();
 const slot = Number(input.sim_slot);
 const stamp = Number(input.received_at);
 if (!/^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$/.test(queueId) || !/^[a-fA-F0-9]{16}$/.test(device) || !["reseller","somtel"].includes(sender.toLowerCase()) || ![1,2].includes(slot) || body.length<35 || body.length>800 || !Number.isFinite(stamp) || stamp<Date.now()-72*3600000 || stamp>Date.now()+30000) return reply({error:"invalid_sms_data"},400);
 const url=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if (!url || !key) return reply({error:"server_not_configured"},500);
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("confirm_al_islaam_somtel_sms",{p_queue_id:queueId,p_device_id:device,p_sim_slot:slot,p_sender:sender,p_sms_body:body,p_received_at:new Date(stamp).toISOString()});
 if(error){ console.error("somtel_confirmation_rpc",error.code); return reply({error:"verification_unavailable"},503); }
 return reply(data ?? {success:false,reason:"empty_result"});
});