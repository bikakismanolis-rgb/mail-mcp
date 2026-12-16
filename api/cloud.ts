import { accountFor,config as isolatedConfig,scope as mailScope } from "../src/isolated.js";
import { identity, link, tenantConfig, unseal } from "../src/tenant.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { authorize, discovery, scope, selectYahoo, settings } from "../src/cloud.js";
import { loadConfig } from "../src/config.js";
import { serveMcp } from "../src/http.js";

export const config = { maxDuration: 120 };

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "no-store");
  function reply(status: number, body: unknown) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }
  if (process.env.CLOUD_ENABLED !== "true") return reply(404, { error: "disabled" });
  try {
    if (process.env.CLOUD_PROVIDER === "isolated") {
      const t=isolatedConfig();
      const meta="/.well-known/oauth-protected-resource/api/cloud";
      const u=new URL(req.url??"/",t.resource);
      if(req.method==="GET" && (u.searchParams.has("metadata") || u.pathname===meta))
        return reply(200,{resource:t.resource,authorization_servers:[t.issuer],
          scopes_supported:[mailScope],bearer_methods_supported:["header"]});
      if(req.method!=="POST")return reply(405,{error:"POST required"});
      const account=await accountFor(t,req.headers.authorization);
      if(!account){
        res.setHeader("WWW-Authenticate",`Bearer resource_metadata="${t.issuer}${meta}", scope="${mailScope}"`);
        return reply(401,{error:"unauthorized"});
      }
      return serveMcp(req,res,{accounts:[account],allowSend:false,authToken:""},true);
    }
    if (process.env.CLOUD_PROVIDER === "supabase") {
      const t = tenantConfig();
      const meta = "/.well-known/oauth-protected-resource/api/cloud";
      const u = new URL(req.url ?? "/", t.resource);
      if (req.method === "GET" && (u.searchParams.has("metadata") || u.pathname === meta))
        return reply(200, { resource: t.resource, authorization_servers: [t.issuer],
          scopes_supported: ["openid","email"], bearer_methods_supported: ["header"] });
      if (req.method !== "POST") return reply(405, { error: "POST required" });
      const who = await identity(t, req.headers.authorization, "mcp");
      const data = who && await link(t, who.owner, "read", who.grant);
      if (!who || !data) {
        res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${t.origin}${meta}", scope="openid email"`);
        return reply(401, { error: "unauthorized" });
      }
      const account = unseal(t, who.owner, data);
      return serveMcp(req, res, { accounts: [account], allowSend: false, authToken: "" }, true);
    }
    if (process.env.CLOUD_PROVIDER && process.env.CLOUD_PROVIDER !== "introspection")
      return reply(503, { error: "invalid provider" });
    const c = settings(process.env);
    const url = new URL(req.url ?? "/", c.resource);
    if (req.method === "GET" && (url.searchParams.has("metadata") ||
        url.pathname === new URL(c.metadata).pathname)) return reply(200, discovery(c));
    if (req.method !== "POST") return reply(405, { error: "POST required" });
    if (!await authorize(c, req.headers.authorization)) {
      res.setHeader("WWW-Authenticate", `Bearer resource_metadata="${c.metadata}", scope="${scope}"`);
      return reply(401, { error: "unauthorized" });
    }
    const account = selectYahoo(c, loadConfig().accounts);
    return serveMcp(req, res, { accounts: [account], allowSend: false, authToken: "" }, true);
  } catch {
    return reply(503, { error: "authorization or mailbox unavailable" });
  }
}
