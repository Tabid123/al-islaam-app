import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const reply = (body: unknown, status=200) => new Response(JSON.stringify(body), {status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
Deno.serve(async (req) => {
  if(req.method==="OPTIONS") return new Response(null,{headers:cors});
  if(req.method!=="POST") return reply({success:false,message:"Method not allowed"},405);
  let input:Record<string,unknown>;
  try {input=await req.json(); if(!input || typeof input!=="object") throw Error();} catch {return reply({success:false,message:"Invalid request"},400);}
  const orderId=String(input.order_id??"");
  const receiver=String(input.receiver_phone??"");
  const token=typeof input.retry_token==="string"?input.retry_token:"";
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)||!/^\d{9}$/.test(receiver)||!/^[0-9a-f]{64}$/.test(token))
    return reply({success:false,message:"Dalabka ama lambarka lama xaqiijin"},400);
  const url=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url || !key) return reply({success:false,message:"Service unavailable"},503);
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token))),b=>b.toString(16).padStart(2,"0")).join("");
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await db.rpc("queue_token_customer_retry",{p_order_id:orderId,p_new_receiver_phone:receiver,p_token_hash:hash});
  if(error){console.error("customer_retry",error.code);return reply({success:false,message:"Dalabka lama gelin safka dirista"},503);}
  return reply(data??{success:false,message:"Dalabka lama gelin safka dirista"});
});
