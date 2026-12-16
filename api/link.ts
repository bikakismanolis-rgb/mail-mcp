import type { IncomingMessage, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { identity, link, seal, tenantConfig, yahoo } from "../src/tenant.js";
import { listFolders } from "../src/mail.js";
import { page } from "../src/link-page.js";

export const config = { maxDuration: 60 };
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  function reply(status: number, body: unknown) {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  }
  if (process.env.CLOUD_ENABLED !== "true" || process.env.CLOUD_PROVIDER !== "supabase")
    return reply(404, {});
  try {
    const c = tenantConfig();
    if (req.method === "GET") {
      const nonce = randomBytes(20).toString("base64");
      res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'nonce-" + nonce +
        "'; style-src 'nonce-" + nonce + "'; connect-src 'self' " + c.project +
        "; form-action 'none'; frame-ancestors 'none'; base-uri 'none'");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(page(nonce, { issuer: c.issuer, key: c.publishable,
        client: c.client, callback: c.callback }));
    }
    if (req.method !== "POST" || req.headers.origin !== c.origin ||
        req.headers["content-type"]?.split(";")[0] !== "application/json") return reply(403, {});
    const who = await identity(c, req.headers.authorization, "web");
    if (!who) return reply(401, {});
    const headers = { apikey: c.publishable, authorization: "Bearer " + who.token };
    const user = await fetch(c.issuer + "/user", { headers, redirect: "error", cache: "no-store",
      signal: AbortSignal.timeout(6000) });
    if (!user.ok) return reply(401, {});
    const profile = z.object({ id: z.string().uuid(), email: z.string().email(),
      email_confirmed_at: z.string().min(1) }).parse(await user.json());
    if (profile.id !== who.owner) return reply(403, {});
    const input = z.object({ action: z.enum(["create","status","remove"]),
      password: z.string().max(64).optional() }).strict().safeParse((req as IncomingMessage & {body?: unknown}).body);
    if (!input.success) return reply(400, {});
    const { action, password } = input.data;
    if (action === "status") return reply(200, { linked: await link(c, who.owner, action) === "linked" });
    if (action === "remove") {
      await link(c, who.owner, "remove");
      const revoked = await fetch(c.issuer + "/user/oauth/grants?client_id=" + c.client, {
        method: "DELETE", headers, redirect: "error", signal: AbortSignal.timeout(6000) });
      return reply(200, { removed: true, revoked: revoked.ok || revoked.status === 404 });
    }
    const pass = password?.replace(/ /g, "") ?? "";
    let folders;
    try { folders = await listFolders(yahoo(profile.email, pass)); }
    catch { return reply(422, { error: "yahoo" }); }
    await link(c, who.owner, "create", seal(c, who.owner, profile.email, pass));
    return reply(200, { count: folders.length, inbox: folders.some(f => f.path.toUpperCase() === "INBOX") });
  } catch { return reply(503, { error: "unavailable" }); }
}
