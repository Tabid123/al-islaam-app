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
    const email=typeof body.email==="string"?body.email.trim().toLowerCase():"";
    const password=typeof body.password==="string"?body.password:"";
    const full_name=typeof body.full_name==="string"?body.full_name.trim():"";
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||email.length>254||password.length<6||password.length>256||!full_name||full_name.length>200||!Array.isArray(body.permissions)||body.permissions.some((x:unknown)=>typeof x!=="string"||!allowed.includes(x))) return reply({error:"Invalid admin details or permissions"},400);
    const permissions=[...new Set<string>(body.permissions)];
    if(!full && (permissions.length===0 || permissions.some(x=>!own.has(x)))) return reply({error:"Cannot grant permissions you do not have"},403);
    const {data:created,error:createError}=await db.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{full_name,display_name:full_name}});
    if(createError || !created.user) return reply({error:createError?.message||"Could not create admin"},400);
    const id=created.user.id;
    // Save explicit permissions first; never expose a temporary full-access admin.
    if(permissions.length){
      const {error}=await db.from("admin_permissions").insert(permissions.map(permission_key=>({user_id:id,permission_key})));
      if(error){ await db.auth.admin.deleteUser(id); return reply({error:"Could not save permissions"},500); }
    }
    const {error:grantError}=await db.from("user_roles").insert({user_id:id,role:"admin"});
    if(grantError){ await db.auth.admin.deleteUser(id); return reply({error:"Could not assign admin role"},500); }
    return reply({success:true,user_id:id,email,full_name});
  }catch{ return reply({error:"Server request failed"},500); }
});
