import test from "node:test";
import assert from "node:assert/strict";
import { authorize, discovery, selectYahoo, settings } from "../src/cloud.js";

const env = {
  CLOUD_ORIGIN: "https://mail.example", CLOUD_ISSUER: "https://auth.example",
  CLOUD_INTROSPECTION: "https://auth.example/check", CLOUD_CLIENT_ID: "resource",
  CLOUD_CLIENT_SECRET: "fixture", CLOUD_SUBJECT: "owner", CLOUD_YAHOO_ID: "personal",
};
const c = settings(env);
const claims = { active: true, sub: "owner", iss: c.issuer, aud: c.resource,
  scope: "openid mail:folders", exp: Math.floor(Date.now()/1000) + 600 };
const bearer = "Bearer fixture";
const mock = (changes = {}) => async () => Response.json({ ...claims, ...changes });

test("discovery exposes only public data", () => {
  assert.deepEqual(discovery(c), { resource: "https://mail.example/api/cloud",
    authorization_servers: ["https://auth.example"], scopes_supported: ["mail:folders"],
    bearer_methods_supported: ["header"] });
});
test("reject unsafe or incomplete configuration", () => {
  for (const change of [{ CLOUD_ORIGIN: "http://mail.example" }, { CLOUD_SUBJECT: "" },
    { CLOUD_INTROSPECTION: "https://other.example/check" }])
    assert.throws(() => settings({ ...env, ...change }));
});
test("reject missing credentials without contacting issuer", async () => {
  for (const h of [undefined, "Basic fixture", "Bearer ", "Bearer a b"])
    assert.equal(await authorize(c, h, async () => { throw Error("unexpected"); }), false);
});
test("introspect on every request including after revocation", async () => {
  let calls = 0;
  const check = () => authorize(c, bearer, async (url, init) => {
    assert.equal(url, c.endpoint);
    assert.equal(init?.redirect, "error");
    assert.equal(init?.method, "POST");
    assert.equal((init?.body as URLSearchParams).get("token"), "fixture");
    assert.equal(new Headers(init?.headers).get("authorization"),
      "Basic " + Buffer.from("resource:fixture").toString("base64"));
    return Response.json({ ...claims, active: ++calls === 1 });
  });
  assert.equal(await check(), true);
  assert.equal(await check(), false);
});
test("audience array supported", async () => {
  assert.equal(await authorize(c, bearer, mock({ aud: [c.resource] })), true);
});
for (const [field, value] of Object.entries({ active: "true", sub: "other", iss: "other",
  aud: "other", scope: "mail:folders:write", exp: 1, nbf: claims.exp })) {
  test("reject invalid " + field, async () => {
    assert.equal(await authorize(c, bearer, mock({ [field]: value })), false);
  });
}
test("issuer outage fails closed", async () => {
  await assert.rejects(authorize(c, bearer, async () => new Response(null, { status: 503 })));
});
test("only the configured Yahoo account is selected", () => {
  const box = { id: c.mailbox, provider: "yahoo" };
  assert.deepEqual(selectYahoo(c, [box, { ...box, id: "another" }]), box);
  assert.throws(() => selectYahoo(c, [{ ...box, provider: "gmail" }]));
  assert.throws(() => selectYahoo(c, [box, box]));
});
