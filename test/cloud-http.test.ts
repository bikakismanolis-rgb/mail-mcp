import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import handler from "../api/cloud.js";

test("cloud endpoint isolates Yahoo and cannot execute message tools", async (t) => {
  const original = process.env;
  const localFetch = globalThis.fetch;
  const server = createServer((req, res) => void handler(req, res));
  t.after(() => {
    process.env = original;
    globalThis.fetch = localFetch;
    server.close();
  });
  const primary = "fixture-secret-for-local-testing";
  process.env = {
    ...Object.fromEntries(Object.entries(original).filter(([key]) => !/^(MAIL_|MCP_|CLOUD_)/i.test(key))),
    CLOUD_ORIGIN: "https://mail.example", CLOUD_ISSUER: "https://auth.example",
    CLOUD_INTROSPECTION: "https://auth.example/check", CLOUD_CLIENT_ID: "resource",
    CLOUD_CLIENT_SECRET: "fixture", CLOUD_SUBJECT: "owner", CLOUD_YAHOO_ID: "personal",
    MCP_AUTH_TOKEN: primary, MAIL_ALLOW_SEND: "true",
    MAIL_ACCOUNTS: JSON.stringify(["personal", "other"].map(id =>
      ({ id, provider: "yahoo", email: id + "@yahoo.com", password: "fixture" }))),
  };
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "https://auth.example/check");
    return Response.json({ active: (init?.body as URLSearchParams).get("token") === "valid",
      sub: "owner", iss: "https://auth.example", aud: "https://mail.example/api/cloud",
      scope: "mail:folders", exp: Date.now()/1000 + 300 });
  };
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const endpoint = base + "/api/cloud";
  const post = (token: string, method = "tools/list", params = {}) => localFetch(endpoint, {
    method: "POST", headers: { authorization: "Bearer " + token,
      accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  assert.equal((await post("valid")).status, 404);
  process.env.CLOUD_ENABLED = "true";
  const denied = await post(primary);
  assert.equal(denied.status, 401);
  assert.match(denied.headers.get("www-authenticate") ?? "", /oauth-protected-resource/);
  assert.equal((await localFetch(endpoint + "?token=" + primary, { method: "POST" })).status, 401);
  const metadata = await localFetch(base + "/.well-known/oauth-protected-resource/api/cloud");
  assert.equal((await metadata.json() as any).resource, "https://mail.example/api/cloud");
  const list = await (await post("valid")).json() as any;
  assert.deepEqual(list.result.tools.map((tool: {name: string}) => tool.name).sort(),
    ["list_accounts", "list_folders"]);
  const call = async (name: string, args = {}) =>
    await (await post("valid", "tools/call", { name, arguments: args })).json() as any;
  const data = JSON.parse((await call("list_accounts")).result.content[0].text);
  assert.deepEqual(data, { sendEnabled: false,
    accounts: [{ id: "personal", provider: "yahoo", email: "personal@yahoo.com" }] });
  assert.equal((await call("list_folders", { account: "other" })).result.isError, true);
  const blocked = await call("read_email");
  assert.ok(blocked.error || blocked.result.isError);
});
