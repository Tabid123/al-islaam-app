import { createClient } from "npm:@supabase/supabase-js@2.95.0";
const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type, x-supabase-api-version","Access-Control-Allow-Methods":"POST, OPTIONS"};
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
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
    if(!superAdmin && !admin) return reply({error:"Only super admin can edit admins"},403);
    const {data:rows,error:permError}=await db.from("admin_permissions").select("permission_key").eq("user_id",auth.user.id);
    if(permError) return reply({error:"Could not verify permissions"},500);
    const own=new Set((rows||[]).map(r=>r.permission_key));
    // Full-access admin (no permission rows) is the legacy owner rule used
    // by get-admin-details / add-admin-user and the admin UI.
    const full=superAdmin || own.size===0;
    if(!full && !own.has("manage_admins")) return reply({error:"Only super admin can edit admins"},403);
    const body=await req.json().catch(()=>null);
    if(!body || typeof body!=="object") return reply({error:"Invalid admin"},400);
    // Edit payload from AdminManagement saveProfile:
    // { user_id, full_name?, email?, password? } — no permissions field.
    // Permissions are saved separately (admin_permissions table), so they
    // must never be required here; requiring them (add-admin-user's rule)
    // made every Kaydi fail with "Invalid admin details or permissions".
    // Accept the alias spellings too so a UI/edge rename cannot break edit.
    const user_id=[body.user_id,body.userId,body.id].find(v=>typeof v==="string")||"";
    if(!uuid.test(user_id)) return reply({error:"Invalid admin"},400);
    const full_name=([body.full_name,body.fullName,body.name].find(v=>typeof v==="string")||"").trim();
    const email=typeof body.email==="string"?body.email.trim().toLowerCase():"";
    const password=[body.password,body.new_password].find(v=>typeof v==="string")||"";
    if(email && (email.length>254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return reply({error:"Email-ku sax ma aha"},400);
    if(password && (password.length<6||password.length>256)) return reply({error:"Password-ku waa inuu ugu yaraan 6 xaraf noqdaa"},400);
    if(full_name.length>200) return reply({error:"Magacu aad buu u dheer yahay"},400);
    // Target must be an existing admin/super_admin.
    const {data:targetRoles}=await db.from("user_roles").select("role").eq("user_id",user_id).in("role",["admin","super_admin"]);
    if(!targetRoles?.length) return reply({error:"Admin lama helin"},404);
    const attrs: Record<string, unknown> = {};
    if(email) attrs.email=email;
    if(password) attrs.password=password;
    if(full_name){
      const {data:existing}=await db.auth.admin.getUserById(user_id);
      attrs.user_metadata={...(existing?.user?.user_metadata||{}),full_name,display_name:full_name};
    }
    if(!Object.keys(attrs).length) return reply({success:true});
    const {error}=await db.auth.admin.updateUserById(user_id,attrs);
    if(error) return reply({error:error.message},400);
    return reply({success:true});
  }catch{ return reply({error:"Server request failed"},500); }
});
