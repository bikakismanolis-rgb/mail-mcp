// Single-owner OAuth resource server. No local sessions or fallback to setup keys.
export const scope = "mail:folders";
export function settings(env: NodeJS.ProcessEnv) {
  function need(key: string) {
    const value = env["CLOUD_" + key]?.trim();
    if (!value) throw new Error("Missing CLOUD_" + key);
    return value;
  }
  function secure(key: string) {
    const url = new URL(need(key));
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      throw new Error("Invalid CLOUD_" + key);
    return url;
  }
  const base = secure("ORIGIN");
  const issuer = secure("ISSUER");
  const endpoint = secure("INTROSPECTION");
  if (base.pathname !== "/" || issuer.origin !== endpoint.origin)
    throw new Error("Invalid OAuth origins");
  return {
    resource: base.origin + "/api/cloud",
    metadata: base.origin + "/.well-known/oauth-protected-resource/api/cloud",
    issuer: need("ISSUER"), endpoint: endpoint.href,
    owner: need("SUBJECT"), mailbox: need("YAHOO_ID"),
    client: need("CLIENT_ID"), secret: need("CLIENT_SECRET"),
  };
}
type Settings = ReturnType<typeof settings>;

export function discovery(c: Settings) {
  return { resource: c.resource, authorization_servers: [c.issuer],
    scopes_supported: [scope], bearer_methods_supported: ["header"] };
}

export async function authorize(c: Settings, header?: string, request = fetch) {
  const match = /^Bearer ([a-z0-9._~+/-]+=*)$/i.exec(header ?? "");
  if (!match || match[1].length > 8192) return false;
  const encode = (value: string) => new URLSearchParams({ v: value }).toString().slice(2);
  const credentials = Buffer.from(encode(c.client) + ":" + encode(c.secret)).toString("base64");
  const response = await request(c.endpoint, {
    method: "POST", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(5000),
    headers: { authorization: "Basic " + credentials, accept: "application/json" },
    body: new URLSearchParams({ token: match[1], token_type_hint: "access_token" }),
  });
  if (!response.ok) throw new Error("Introspection unavailable");
  const t = await response.json() as Record<string, unknown> | null;
  const now = Date.now() / 1000;
  return t?.active === true && t.iss === c.issuer && t.sub === c.owner &&
    (t.aud === c.resource || (Array.isArray(t.aud) && t.aud.includes(c.resource))) &&
    typeof t.exp === "number" && Number.isFinite(t.exp) && t.exp > now &&
    (t.nbf === undefined || (typeof t.nbf === "number" && t.nbf <= now)) &&
    typeof t.scope === "string" && t.scope.split(" ").includes(scope);
}

export function selectYahoo<T extends { id: string; provider: string }>(c: Settings, accounts: T[]) {
  const hits = accounts.filter(a => a.id === c.mailbox && a.provider === "yahoo");
  if (hits.length !== 1) throw new Error("Missing or ambiguous Yahoo mailbox");
  return hits[0];
}
