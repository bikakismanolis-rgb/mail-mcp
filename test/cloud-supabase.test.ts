import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { randomUUID, randomBytes } from "node:crypto";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import cloud from "../api/cloud.js";
import portal from "../api/link.js";
import legacy from "../api/mcp.js";
import { seal, tenantConfig } from "../src/tenant.js";

test("Supabase mode with local issuer keys, mock storage and real MCP transport", async t => {
  const env = process.env, request = globalThis.fetch;
  const server = createServer((req,res)=>{
    const handler = req.url === "/api/link" ? portal : req.url === "/api/mcp" ? legacy : cloud;
    void handler(req,res);
  });
  t.after(()=>{server.close(); process.env=env; globalThis.fetch=request;});
  process.env={ ...env, CLOUD_PROVIDER:"supabase", CLOUD_ENABLED:"true",
    CLOUD_ORIGIN:"https://mail.example", MAILCLOUD_PROJECT:"https://mock.supabase.co",
    MAILCLOUD_PUBLIC:"sb_publishable_demo", MAILCLOUD_SECRET:"sb_secret_demo",
    MAILCLOUD_CALLBACK:"https://chatgpt.com/example", MAILCLOUD_KEY:randomBytes(32).toString("base64"),
    MAILCLOUD_CLIENT:randomUUID() };
  const c=tenantConfig(), sub=randomUUID(), grant=randomUUID();
  const pair=await generateKeyPair("ES256");
  let revoked=false;
  const signed=await new SignJWT({ sub,session_id:randomUUID(),client_id:c.client,mail_access:"folders",
    role:"authenticated",mail_grant:grant }).setProtectedHeader({alg:"ES256",kid:"1"})
    .setIssuer(c.issuer).setAudience(c.resource).setIssuedAt().setExpirationTime("5m").sign(pair.privateKey);
  globalThis.fetch=async (url,init)=>{
    if(String(url)===c.issuer+"/.well-known/jwks.json")
      return Response.json({keys:[{...await exportJWK(pair.publicKey),kid:"1"}]});
    assert.equal(url,c.project+"/rest/v1/rpc/mail_link");
    assert.deepEqual(JSON.parse(String(init?.body)),{p_owner:sub,p_action:"read",p_value:grant});
    return Response.json(revoked?null:seal(c,sub,"person@yahoo.com","abcdefghijklmnop"));
  };
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const base="http://127.0.0.1:"+(server.address() as AddressInfo).port;
  const post=()=>request(base+"/api/cloud",{method:"POST",headers:{authorization:"Bearer "+signed,
    "content-type":"application/json",accept:"application/json, text/event-stream"},
    body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"list_accounts",arguments:{}}})});
  assert.equal((await request(base+"/api/mcp")).status,404);
  const ui=await request(base+"/api/link");
  assert.ok(ui.headers.get("content-security-policy")?.includes("frame-ancestors 'none'"));
  assert.ok(!(await ui.text()).includes(c.secret));
  const ok=await post();
  assert.equal(ok.status,200);
  const body=await ok.text();
  assert.match(body,/person@yahoo.com/);
  assert.ok(!body.includes("abcdefghijklmnop"));
  revoked=true;
  assert.equal((await post()).status,401);
});
