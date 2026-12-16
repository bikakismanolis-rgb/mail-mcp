import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
test("runtime is isolated and can only rotate valid grants",async t=>{
  const db=new PGlite();
  t.after(async()=>{ await db.close(); });
  await db.exec("create role anon; create role authenticated; create role service_role; create table public.other_app(id int);");
  await db.exec(await readFile(new URL("../isolated.sql",import.meta.url),"utf8"));
  const run=async(op:string,p:object)=>(await db.query<{v:string|null}>(
    "select mail_mcp.run($1,$2) v",[op,JSON.stringify(p)])).rows[0].v;
  await db.exec("set role authenticated");
  await assert.rejects(run("read",{}));
  await db.exec("reset role; set role mail_mcp_runtime");
  await assert.rejects(db.exec("select * from public.other_app"));
  await assert.rejects(db.exec("select * from mail_mcp.grants"));
  for(let i=0;i<6;i++)assert.equal(await run("limit",{bucket:"test"}),i<5?"ok":"slow");
  const owner="a".repeat(64), box="b".repeat(100);
  await run("grant",{owner,box,code:"one",challenge:"s256"});
  const exchange={old:"one",challenge:"s256",access:"two",refresh:"three"};
  assert.equal(await run("code",{...exchange,challenge:"wrong"}),null);
  assert.equal(await run("code",exchange),"ok");
  assert.equal(await run("code",exchange),null);
  assert.deepEqual(JSON.parse((await run("read",{hash:"two"}))!),{box,owner});
  const refresh={old:"three",access:"four",refresh:"five"};
  assert.equal(await run("refresh",refresh),"ok");
  assert.equal(await run("refresh",refresh),null);
  assert.equal(await run("read",{hash:"two"}),null);
  await run("revoke",{hash:"five"});
  assert.equal(await run("read",{hash:"four"}),null);
});
import { randomBytes,createHash } from "node:crypto";
import { authorization,client,callback,connect,exchange,accountFor,revoke,csrf } from "../src/isolated.js";
const c={issuer:"https://mail.example",resource:"https://mail.example/api/cloud",key:randomBytes(32)};
const verifier=randomBytes(32).toString("base64url");
const challenge=createHash("sha256").update(verifier).digest("base64url");
const params={client_id:client,redirect_uri:callback,response_type:"code",code_challenge_method:"S256",
 code_challenge:challenge,resource:c.resource,scope:"mail:folders",state:"abc"};
test("only exact ChatGPT client, callback and resource with S256",()=>{
 const q=new URLSearchParams(params);
 assert.equal(authorization(c,q).result.searchParams.get("iss"),c.issuer);
 for(const key of Object.keys(params).filter(k=>k!=="state")){
   const bad=new URLSearchParams({...params,[key]:"wrong"});
   assert.throws(()=>authorization(c,bad));
 }
 const before=csrf(c,q,"sample");
 q.append("state","second");
 assert.throws(()=>authorization(c,q));
 assert.notEqual(csrf(c,q,"sample"),before);
});
test("local OAuth lifecycle with simulated Yahoo, session refresh and revocation", async t=>{
 const db=new PGlite(); t.after(async()=>{await db.close()});
 await db.exec("create role anon; create role authenticated; create role service_role;");
 await db.exec(await readFile(new URL("../isolated.sql",import.meta.url),"utf8"));
 await db.exec("set role mail_mcp_runtime");
 const run=async(op:string,p:object)=>(await db.query<{v:string|null}>(
   "select mail_mcp.run($1,$2) v",[op,JSON.stringify(p)])).rows[0].v;
 const code=await connect(c,"person@yahoo.com","abcdefghijklmnop",challenge,run,async()=>[]);
 const input={grant_type:"authorization_code",code,client_id:client,redirect_uri:callback,code_verifier:verifier};
 assert.equal(await exchange(c,{...input,code_verifier:"b".repeat(43)},run),null);
 const first=await exchange(c,input,run);
 assert.ok(first);
 assert.equal(await exchange(c,input,run),null);
 assert.equal((await accountFor(c,"Bearer "+first.access_token,run))?.email,"person@yahoo.com");
 const swap={grant_type:"refresh_token",client_id:client,refresh_token:first.refresh_token};
 const second=await exchange(c,swap,run);
 assert.ok(second);
 assert.equal(await exchange(c,swap,run),null);
 assert.equal(await accountFor(c,"Bearer "+first.access_token,run),null);
 await revoke(second.refresh_token,run);
 assert.equal(await accountFor(c,"Bearer "+second.access_token,run),null);
});

import {checkPilot} from "../src/isolated.js";
test("runtime secrets are used only on the approved Vercel Preview branch",()=>{
 const pilot={VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"codex/cloud-yahoo-folders"};
 assert.doesNotThrow(()=>checkPilot(pilot));
 assert.throws(()=>checkPilot({...pilot,VERCEL_ENV:"production"}));
 assert.throws(()=>checkPilot({...pilot,VERCEL_GIT_COMMIT_REF:"main"}));
 assert.throws(()=>checkPilot({}));
});
