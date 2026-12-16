import { poolCA } from "./pool-ca.js";
import { createHash, createHmac, randomBytes } from "node:crypto";
import postgres from "postgres";
import { z } from "zod";
import { seal, unseal, yahoo } from "./tenant.js";
import { listFolders } from "./mail.js";

export const client="https://chatgpt.com/oauth/client.json";
export const callback="https://chatgpt.com/connector_platform_oauth_redirect";
export const scope="mail:folders";
const random=()=>randomBytes(32).toString("base64url");
const hash=(s:string)=>createHash("sha256").update(s).digest("base64url");
const digest=(s:string)=>createHash("sha256").update(s).digest("hex");
export type Run=(op:string,p:Record<string,string>)=>Promise<string|null>;
export function checkPilot(env:NodeJS.ProcessEnv){
  if(env.VERCEL_ENV!=="preview" || env.VERCEL_GIT_COMMIT_REF!=="codex/cloud-yahoo-folders")
    throw Error("Outside approved preview");
}
let sql: ReturnType<typeof postgres> | undefined;
export const run:Run=async(op,p)=>{
  checkPilot(process.env);
  const host=process.env.MAIL_POOL_HOST??"";
  const user=process.env.MAIL_POOL_USER??"";
  const password=process.env.MAIL_POOL_PASSWORD;
  if(!/^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(host) ||
     !/^mail_mcp_runtime\.[a-z]{20}$/.test(user) || !password) throw Error("Database unavailable");
  sql??=postgres({host,port:6543,user,password,database:"postgres",ssl:{ca:poolCA,rejectUnauthorized:true},
    prepare:false,max:1,idle_timeout:10,connect_timeout:6,onnotice:()=>{}});
  const rows=await sql`select mail_mcp.run(${op},${JSON.stringify(p)}::jsonb) as result`;
  return rows[0].result;
};
export function config(){
  checkPilot(process.env);
  const url=new URL(process.env.CLOUD_ORIGIN??"");
  const key=Buffer.from(process.env.MAILCLOUD_KEY??"","base64");
  if(url.protocol!=="https:" || url.href!==url.origin+"/" || key.length!==32)
    throw Error("Invalid configuration");
  return {issuer:url.origin,resource:url.origin+"/api/cloud",key};
}
type C=ReturnType<typeof config>;
export function discovery(c:C){
  return { issuer:c.issuer,authorization_endpoint:c.issuer+"/api/authorize",
    token_endpoint:c.issuer+"/api/token",revocation_endpoint:c.issuer+"/api/revoke",
    response_types_supported:["code"],grant_types_supported:["authorization_code","refresh_token"],
    client_id_metadata_document_supported:true,authorization_response_iss_parameter_supported:true,
    token_endpoint_auth_methods_supported:["none"],code_challenge_methods_supported:["S256"],
    scopes_supported:[scope] };
}
export function authorization(c:C,q:URLSearchParams){
  for(const name of q.keys()) if(q.getAll(name).length!==1)throw Error("Duplicate parameter");
  const params=z.object({client_id:z.literal(client),redirect_uri:z.literal(callback),
    response_type:z.literal("code"),scope:z.literal(scope).optional(),resource:z.literal(c.resource),
    code_challenge_method:z.literal("S256"),code_challenge:z.string().regex(/^[\w-]{43}$/),
    state:z.string().min(1).max(2048)}).parse(Object.fromEntries(q));
  const result=new URL(callback);
  result.searchParams.set("iss",c.issuer);
  result.searchParams.set("state",params.state);
  return {result,challenge:params.code_challenge};
}
export function csrf(c:C,q:URLSearchParams,nonce:string){
  return createHmac("sha256",c.key).update(JSON.stringify([nonce,q.toString()])).digest("base64url");
}
export async function connect(c:C,email:string,pass:string,challenge:string|null,db=run,verify=listFolders){
  email=email.trim().toLowerCase();
  pass=pass.replaceAll(" ","");
  const account=yahoo(email,pass);
  const owner=createHmac("sha256",c.key).update(email).digest("hex");
  if(await db("limit",{bucket:owner})!=="ok")throw Error("Try later");
  await verify(account);
  if(!challenge){await db("unlink",{owner});return "";}
  const code=random();
  if(await db("grant",{owner,box:seal(c,owner,email,pass),code:digest(code),challenge})!=="ok")
    throw Error("Grant unavailable");
  return code;
}
export async function exchange(c:C,p:Record<string,string>,db=run){
  if(p.client_id!==client || (p.resource!==undefined && p.resource!==c.resource) ||
    (p.scope!==undefined && p.scope!==scope))return null;
  const initial=p.grant_type==="authorization_code";
  if(initial && (p.redirect_uri!==callback || !/^[\w.~-]{43,128}$/.test(p.code_verifier??"")))return null;
  if(!initial && p.grant_type!=="refresh_token")return null;
  const token=initial?p.code:p.refresh_token;
  if(!/^[\w-]{43}$/.test(token??""))return null;
  const access=random(),refresh=random();
  const ok=await db(initial?"code":"refresh",{old:digest(token),challenge:initial?hash(p.code_verifier):"",
    access:digest(access),refresh:digest(refresh)});
  return ok==="ok"?{access_token:access,refresh_token:refresh,expires_in:600,scope,token_type:"Bearer"}:null;
}
export async function accountFor(c:C,header?:string,db=run){
  const token=/^Bearer ([\w-]{43})$/i.exec(header??"")?.[1];
  if(!token)return null;
  const row=await db("read",{hash:digest(token)});
  if(!row)return null;
  const data=JSON.parse(row);
  return unseal(c,data.owner,data.box);
}
export async function revoke(token:string,db=run){await db("revoke",{hash:digest(token)});}
