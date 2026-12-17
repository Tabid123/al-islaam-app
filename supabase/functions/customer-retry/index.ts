import { createClient } from "https://esm.sh/@supabase/supabase-js@2.57.4";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, x-client-info, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const refPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
Deno.serve(async req=>{
 if(req.method==="OPTIONS")return new Response(null,{headers:cors});
 if(req.method!=="POST")return reply({success:false,message:"Method not allowed"},405);
 let b:any;
 try{b=await req.json();}catch{return reply({success:false,message:"Invalid request"},400);}
 if(!b||typeof b.order_id!=="string"||!uuid.test(b.order_id)||typeof b.receiver_phone!=="string"||!/^\d{9}$/.test(b.receiver_phone)||typeof b.checkout_reference!=="string"||!refPattern.test(b.checkout_reference))return reply({success:false,message:"Dalabka ama lambarka lama xaqiijin"},400);
 const url=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
 if(!url||!key)return reply({success:false,message:"Adeegga hadda lama heli karo"},503);
 const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
 const {data,error}=await db.rpc("customer_retry_existing_order",{p_order_id:b.order_id,p_receiver_phone:b.receiver_phone,p_checkout_reference:b.checkout_reference});
 if(error||data?.success!==true||data?.order_id!==b.order_id||!data?.queue_id)return reply({success:false,message:"Dalabka dib looma diri karo. Hubi lambarka ama la xiriir maamulka."});
 return reply({success:true,order_id:data.order_id,queue_id:data.queue_id});
});
