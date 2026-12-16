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
