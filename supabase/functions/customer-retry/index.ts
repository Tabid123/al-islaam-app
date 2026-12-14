import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const reply = (body: unknown, status=200) => new Response(JSON.stringify(body), {status,headers:{...cors,"Content-Type":"application/json"}});
Deno.serve(async (req) => {
  if(req.method==="OPTIONS") return new Response(null,{headers:cors});
  if(req.method!=="POST") return reply({success:false,message:"Method not allowed"},405);
  const token = req.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1];
  if(!token) return reply({success:false,message:"Xaqiijin ayaa loo baahan yahay"},401);
  const url=Deno.env.get("SUPABASE_URL"), key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if(!url || !key) return reply({success:false,message:"Service unavailable"},503);
  const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:{user},error:authError}=await db.auth.getUser(token);
  if(authError || !user?.phone || !user.phone_confirmed_at) return reply({success:false,message:"Xaqiijin ayaa loo baahan yahay"},401);
  let input:Record<string,unknown>;
  try {input=await req.json(); if(!input || typeof input!=="object") throw Error();} catch {return reply({success:false,message:"Invalid request"},400);}
  const orderId=String(input.order_id??"");
  const receiver=String(input.receiver_phone??"");
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)||!/^\d{9}$/.test(receiver))return reply({success:false,message:"Lambar sax ah geli"},400);
  const {data,error}=await db.rpc("queue_verified_customer_retry",{p_order_id:orderId,p_new_receiver_phone:receiver,p_verified_phone:user.phone});
  if(error){console.error("customer_retry",error.code);return reply({success:false,message:"Dalabka lama gelin safka dirista"},503);}
  return reply(data??{success:false,message:"Dalabka lama gelin safka dirista"});
});