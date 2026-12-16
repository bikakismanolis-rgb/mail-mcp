import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { randomBytes, randomUUID } from "node:crypto";
import { generateKeyPair, SignJWT } from "jose";
import { PGlite } from "@electric-sql/pglite";
import { identity, seal, tenantConfig, unseal, yahoo } from "../src/tenant.js";
import { page } from "../src/link-page.js";

const owner = randomUUID(), other = randomUUID(), grant = randomUUID();
const c = tenantConfig({ CLOUD_ORIGIN: "https://mail.example", MAILCLOUD_PROJECT:"https://demo.supabase.co",
  MAILCLOUD_PUBLIC:"sb_publishable_test", MAILCLOUD_SECRET:"sb_secret_only_server",
  MAILCLOUD_CALLBACK:"https://chatgpt.com/example", MAILCLOUD_KEY:randomBytes(32).toString("base64"),
  MAILCLOUD_CLIENT:randomUUID() });
const email = "test@yahoo.com", password = "abcdefghijklmnop";
test("encryption is randomized, authenticated and bound to the tenant", () => {
  const box = seal(c,owner,email,password);
  assert.notEqual(box,seal(c,owner,email,password));
  assert.equal(unseal(c,owner,box).password,password);
  assert.throws(()=>unseal(c,other,box));
  assert.throws(()=>unseal(c,owner,box.slice(0,-6)+"AAAAAA"));
  assert.throws(()=>yahoo("test@gmail.com",password));
  assert.throws(()=>yahoo(email,"bad"));
});
test("browser receives only public configuration and syntactically valid code", () => {
  const html = page("nonce",{issuer:c.issuer,key:c.publishable,client:c.client,callback:c.callback});
  assert.ok(!html.includes(c.secret) && !html.includes(c.key.toString("base64")));
  const code = html.split('<script nonce="nonce">')[1].split('</script>')[0];
  assert.doesNotThrow(()=>new Function(code));
});
test("signed browser and OAuth sessions cannot substitute for each other", async () => {
  const pair = await generateKeyPair("ES256");
  const sign = async (delta: Record<string,unknown>) => "Bearer " + await new SignJWT({
    aud:c.resource,iss:c.issuer,sub:owner,session_id:randomUUID(),role:"authenticated",
    client_id:c.client,mail_grant:grant,mail_access:"folders",...delta
  }).setProtectedHeader({alg:"ES256"}).setIssuedAt().setExpirationTime("5m").sign(pair.privateKey);
  const resolve = async () => pair.publicKey;
  const valid = await sign({});
  assert.equal((await identity(c,valid,"mcp",resolve))?.owner,owner);
  assert.equal(await identity(c,valid,"web",resolve),null);
  const web = await sign({aud:"authenticated",client_id:undefined,mail_grant:undefined,mail_access:undefined});
  assert.equal((await identity(c,web,"web",resolve))?.owner,owner);
  assert.equal(await identity(c,web,"mcp",resolve),null);
  for(const delta of [{aud:"wrong"},{iss:"wrong"},{client_id:randomUUID()},{mail_grant:"bad"},
    {mail_access:"write"},{is_anonymous:true},{role:"anon"}])
    assert.equal(await identity(c,await sign(delta),"mcp",resolve),null);
  const bad = await generateKeyPair("ES256");
  assert.equal(await identity(c,valid,"mcp",async()=>bad.publicKey),null);
});
test("PostgreSQL prevents cross-owner reads and invalidates old grants after reconnect", async t => {
  const db = new PGlite();
  t.after(async()=>{ await db.close(); });
  await db.exec("create role anon; create role authenticated; create role service_role; create role supabase_auth_admin; create schema auth; create table auth.users(id uuid primary key);");
  await db.exec(await readFile(new URL("../mail-cloud.sql",import.meta.url),"utf8"));
  await db.query("insert into auth.users values ($1),($2)",[owner,other]);
  await db.query("insert into mail_private.config(client_id,resource) values ($1,$2)",[c.client,c.resource]);
  const rpc = async (id:string,action:string,value="") =>
    (await db.query<{v:string|null}>("select public.mail_link($1,$2,$3) v",[id,action,value])).rows[0].v;
  const claims = async (client:string) => (await db.query<{v:{mail_grant:string;aud:string}}>(
    "select public.mail_claims($1::jsonb)->'claims' v",[JSON.stringify({user_id:owner,claims:{client_id:client}})])).rows[0].v;
  await db.exec("set role authenticated");
  await assert.rejects(rpc(owner,"status"));
  await assert.rejects(db.query("select * from mail_private.links"));
  await db.exec("reset role; set role service_role");
  const box = seal(c,owner,email,password);
  await rpc(owner,"create",box);
  await rpc(other,"create",seal(c,other,"other@yahoo.com",password));
  await assert.rejects(rpc(owner,"create",box));
  await db.exec("reset role; set role supabase_auth_admin");
  const result = await claims(c.client);
  assert.equal(result.aud,c.resource);
  assert.equal((await claims(randomUUID())).mail_grant,undefined);
  await db.exec("reset role; set role service_role");
  assert.equal(await rpc(owner,"read",result.mail_grant),box);
  assert.equal(await rpc(other,"read",result.mail_grant),null);
  await rpc(owner,"remove");
  assert.equal(await rpc(owner,"read",result.mail_grant),null);
  await rpc(owner,"create",box);
  assert.equal(await rpc(owner,"read",result.mail_grant),null);
});
