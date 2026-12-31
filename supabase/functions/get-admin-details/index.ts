import { createClient } from "npm:@supabase/supabase-js@2.95.0";
const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type, x-supabase-api-version","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
const allowed = ["manage_packages","manage_providers","manage_orders","view_transactions","manage_users","manage_settings","manage_devices","manage_bulk_sms","view_audit_log","manage_admins"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
Deno.serve(async (req) => {
  if(req.method==="OPTIONS") return new Response(null,{status:204,headers:cors});
  if(req.method!=="POST") return reply({error:"Method not allowed"},405);
  try {
    const token = req.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if(!token) return reply({error:"Login required"},401);
    const url=Deno.env.get("SUPABASE_URL");
    const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
    if(!url || !key) return reply({error:"Server configuration unavailable"},500);
    const db=createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false}});
    const {data:auth,error:authError}=await db.auth.getUser(token);
    if(authError || !auth.user) return reply({error:"Login required"},401);
    const {data:roles,error:roleError}=await db.from("user_roles").select("role").eq("user_id",auth.user.id);
    if(roleError) return reply({error:"Could not verify admin role"},500);
    const superAdmin=roles?.some(r=>r.role==="super_admin")===true;
    const admin=roles?.some(r=>r.role==="admin")===true;
    if(!superAdmin && !admin) return reply({error:"Not authorized"},403);
    const {data:rows,error:permError}=await db.from("admin_permissions").select("permission_key").eq("user_id",auth.user.id);
    if(permError) return reply({error:"Could not verify permissions"},500);
    const own=new Set((rows||[]).map(r=>r.permission_key));
    const full=superAdmin || own.size===0;
    if(!full && !own.has("manage_admins")) return reply({error:"Not authorized"},403);
    const body=await req.json().catch(()=>null);
    if(!body || typeof body!=="object") return reply({error:"Invalid request"},400);
    if(!Array.isArray(body.user_ids)||body.user_ids.length>1000||body.user_ids.some((v:unknown)=>typeof v!=="string"||!uuid.test(v))) return reply({error:"Invalid user IDs"},400);
    const ids=[...new Set<string>(body.user_ids)];
    if(!ids.length) return reply({users:[],admins:[]});
    const users=[];
    for(let i=0;i<ids.length;i+=50){
      const {data:targets,error}=await db.from("user_roles").select("user_id").in("user_id",ids.slice(i,i+50)).in("role",["admin","super_admin"]);
      if(error) return reply({error:"Could not load admins"},500);
      const authorizedIds=[...new Set((targets||[]).map(r=>r.user_id))];
      for(const id of authorizedIds){
        const {data,error:readError}=await db.auth.admin.getUserById(id);
        if(readError || !data.user) continue;
        const meta=data.user.user_metadata||{}; const full_name=[meta.full_name,meta.display_name,meta.name].find(v=>typeof v==="string"&&v.trim())?.trim()||""; users.push({id,user_id:id,email:data.user.email,full_name,display_name:full_name});
      }
    }
    return reply({users,admins:users});
  }catch{ return reply({error:"Server request failed"},500); }
});
