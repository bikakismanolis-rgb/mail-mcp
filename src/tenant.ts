import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { parseAccounts } from "./config.js";

const uuid = z.string().uuid();
export function tenantConfig(env = process.env) {
  const required = (key: string) => z.string().min(1).parse(env["MAILCLOUD_" + key]);
  const root = new URL(required("PROJECT"));
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/.test(root.origin) || root.href !== root.origin + "/")
    throw Error("Invalid project");
  const origin = new URL(env.CLOUD_ORIGIN ?? "");
  if (origin.protocol !== "https:" || origin.href !== origin.origin + "/") throw Error("Invalid origin");
  const key = Buffer.from(required("KEY"), "base64");
  if (key.length !== 32) throw Error("Expected 32-byte key");
  const callback = new URL(required("CALLBACK"));
  if (callback.protocol !== "https:" || callback.username || callback.password || callback.hash || callback.search)
    throw Error("Expected exact HTTPS callback");
  const publishable = required("PUBLIC");
  if (!publishable.startsWith("sb_publishable_")) throw Error("Expected publishable key");
  const secret = required("SECRET");
  if (!secret.startsWith("sb_secret_")) throw Error("Expected server key");
  return { origin: origin.origin, issuer: root.origin + "/auth/v1", project: root.origin,
    resource: origin.origin + "/api/cloud", client: uuid.parse(required("CLIENT")),
    callback: callback.href, publishable, secret, key };
}
export type Tenant = ReturnType<typeof tenantConfig>;
const sets = new Map<string, JWTVerifyGetKey>();
function keys(c: Tenant) {
  if (!sets.has(c.issuer)) sets.set(c.issuer, createRemoteJWKSet(
    new URL(c.issuer + "/.well-known/jwks.json"), { timeoutDuration: 5000 }));
  return sets.get(c.issuer)!;
}
export async function identity(c: Tenant, header: string | undefined, mode: "web" | "mcp",
  resolver = keys(c)) {
  const token = /^Bearer ([\w.-]{1,8192})$/i.exec(header ?? "")?.[1];
  if (!token) return null;
  try {
    const { payload: p } = await jwtVerify(token, resolver, {
      issuer: c.issuer, audience: mode === "web" ? "authenticated" : c.resource,
      algorithms: ["ES256", "RS256"], requiredClaims: ["sub","exp","iat","session_id"],
    });
    if (p.role !== "authenticated" || p.is_anonymous === true || !uuid.safeParse(p.session_id).success)
      return null;
    const owner = uuid.parse(p.sub);
    if (mode === "web") {
      if (p.client_id !== undefined || p.mail_grant !== undefined) return null;
      return { owner, token, grant: "" };
    }
    if (p.client_id !== c.client || p.mail_access !== "folders") return null;
    return { owner, token, grant: uuid.parse(p.mail_grant) };
  } catch { return null; }
}

export function yahoo(email: string, password: string) {
  if (!/^[^@\s]+@(?:yahoo\.(?:com|gr|co\.uk)|ymail\.com|rocketmail\.com)$/i.test(email) ||
      !/^[a-zA-Z0-9]{16}$/.test(password)) throw Error("Invalid Yahoo credentials format");
  return parseAccounts(JSON.stringify([{ id: "yahoo", provider: "yahoo", email, password }]))[0];
}

export function seal(c: Pick<Tenant, 'issuer'|'key'>, owner: string, email: string, password: string) {
  yahoo(email, password);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", c.key, iv);
  cipher.setAAD(Buffer.from(c.issuer + "|" + owner + "|yahoo:v1"));
  const body = cipher.update(JSON.stringify([email,password]), "utf8");
  return Buffer.concat([iv, body, cipher.final(), cipher.getAuthTag()]).toString("base64");
}
export function unseal(c: Pick<Tenant, 'issuer'|'key'>, owner: string, value: string) {
  const data = Buffer.from(value, "base64");
  const cipher = createDecipheriv("aes-256-gcm", c.key, data.subarray(0,12));
  cipher.setAAD(Buffer.from(c.issuer + "|" + owner + "|yahoo:v1"));
  cipher.setAuthTag(data.subarray(-16));
  const [email, password] = JSON.parse(Buffer.concat([
    cipher.update(data.subarray(12,-16)), cipher.final()]).toString("utf8"));
  return yahoo(email, password);
}

export async function link(c: Tenant, owner: string, action: "read"|"create"|"remove"|"status", value = "") {
  const response = await fetch(c.project + "/rest/v1/rpc/mail_link", {
    method: "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6000),
    headers: { apikey: c.secret, "Content-Type": "application/json" },
    body: JSON.stringify({ p_owner: uuid.parse(owner), p_action: action, p_value: value }),
  });
  if (!response.ok) throw Error("Mailbox storage unavailable");
  return z.string().nullable().parse(await response.json());
}
