import { ImapFlow } from "imapflow";
import type { FetchMessageObject, SearchObject } from "imapflow";
import nodemailer from "nodemailer";
import MailComposer from "nodemailer/lib/mail-composer";
import { simpleParser } from "mailparser";
import type { Account } from "./config.js";
import { getAccessToken } from "./oauth.js";

const MAX_SOURCE_BYTES = 4_000_000;
const LOCAL_SCAN_LIMIT = 600;

/** Turns library errors into something a person can act on. Never includes secrets. */
export function explainError(err: unknown): string {
  const e = err as { authenticationFailed?: boolean; responseText?: string; code?: string; message?: string };
  if (e?.authenticationFailed) {
    return "the mail server rejected the login: check the address and the app password (or reconnect the account)";
  }
  if (e?.code === "ENOTFOUND" || e?.code === "ECONNREFUSED" || e?.code === "ETIMEDOUT") {
    return `could not reach the mail server (${e.code})`;
  }
  const detail = e?.responseText ? `: ${e.responseText}` : "";
  return `${e?.message ?? String(err)}${detail}`;
}

async function credentials(account: Account) {
  return account.oauth
    ? { user: account.email, accessToken: await getAccessToken(account) }
    : { user: account.email, pass: account.password! };
}

/** Opens a connection, runs `fn`, and always closes the connection again. */
async function withImap<T>(account: Account, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: account.imap.host,
    port: account.imap.port,
    secure: account.imap.secure,
    auth: await credentials(account),
    logger: false,
    socketTimeout: 45_000,
  });
  // Without a listener a dropped socket would crash the process.
  client.on("error", () => {});
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

async function withMailbox<T>(
  account: Account,
  folder: string,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  return withImap(account, async (client) => {
    const lock = await client.getMailboxLock(folder);
    try {
      return await fn(client);
    } finally {
      lock.release();
    }
  });
}

export type FolderInfo = { path: string; name: string; specialUse?: string };

export async function listFolders(account: Account): Promise<FolderInfo[]> {
  return withImap(account, async (client) => {
    const boxes = await client.list();
    return boxes
      .filter((b) => !b.flags?.has("\\Noselect"))
      .map((b) => ({ path: b.path, name: b.name, specialUse: b.specialUse || undefined }));
  });
}

async function findSpecialFolder(client: ImapFlow, use: string, fallbacks: string[]) {
  const boxes = await client.list();
  const hit =
    boxes.find((b) => b.specialUse === use) ??
    boxes.find((b) => fallbacks.includes(b.path.toLowerCase()));
  if (!hit) throw new Error(`could not find the ${use.replace("\\", "")} folder for this account`);
  return hit.path;
}

export type Summary = {
  uid: number;
  date?: string;
  from?: string;
  to?: string;
  subject?: string;
  unread: boolean;
  flagged: boolean;
  hasAttachments?: boolean;
  messageId?: string;
};

function addr(list?: { name?: string; address?: string }[]) {
  if (!list?.length) return undefined;
  return list
    .map((a) => (a.name ? `${a.name} <${a.address ?? ""}>` : (a.address ?? "")))
    .join(", ");
}

function hasAttachment(node: FetchMessageObject["bodyStructure"]): boolean {
  if (!node) return false;
  if (node.disposition === "attachment") return true;
  return (node.childNodes ?? []).some(hasAttachment);
}

function summarize(m: FetchMessageObject): Summary {
  return {
    uid: m.uid,
    date: (m.envelope?.date ?? m.internalDate)
      ? new Date((m.envelope?.date ?? m.internalDate) as Date | string).toISOString()
      : undefined,
    from: addr(m.envelope?.from),
    to: addr(m.envelope?.to),
    subject: m.envelope?.subject,
    unread: !m.flags?.has("\\Seen"),
    flagged: Boolean(m.flags?.has("\\Flagged")),
    hasAttachments: hasAttachment(m.bodyStructure),
    messageId: m.envelope?.messageId,
  };
}

export type SearchParams = {
  folder: string;
  query?: string;
  from?: string;
  to?: string;
  subject?: string;
  since?: string;
  before?: string;
  unreadOnly?: boolean;
  flaggedOnly?: boolean;
  limit: number;
};

function toDate(value: string, field: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`${field} is not a valid date: ${value}`);
  return d;
}

export async function searchEmails(account: Account, p: SearchParams) {
  const criteria: SearchObject = {};
  if (p.query) criteria.text = p.query;
  if (p.from) criteria.from = p.from;
  if (p.to) criteria.to = p.to;
  if (p.subject) criteria.subject = p.subject;
  if (p.since) criteria.since = toDate(p.since, "since");
  if (p.before) criteria.before = toDate(p.before, "before");
  if (p.unreadOnly) criteria.seen = false;
  if (p.flaggedOnly) criteria.flagged = true;
  if (Object.keys(criteria).length === 0) criteria.all = true;

  return withMailbox(account, p.folder, async (client) => {
    const found = await client.search(criteria, { uid: true });
    const uids = (found || []).sort((a, b) => a - b);
    const page = uids.slice(-p.limit);
    if (page.length === 0) return { total: 0, messages: [] as Summary[] };
    const rows = await client.fetchAll(
      page,
      { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true },
      { uid: true },
    );
    const messages = rows.map(summarize).sort((a, b) => b.uid - a.uid);
    return { total: uids.length, messages };
  });
}

export type SenderStats = {
  address: string;
  name?: string;
  total: number;
  unread: number;
  /** True when not a single message from this sender has been opened. */
  neverOpened: boolean;
  latest?: string;
  latestSubject?: string;
  /** Value of the List-Unsubscribe header of the newest message, if any. */
  unsubscribe?: string;
};

/**
 * Groups messages by sender and counts how many are still unread. With
 * `newslettersOnly` it looks only at mail carrying a List-Unsubscribe header,
 * which is how bulk senders mark themselves.
 */
export async function senderStats(
  account: Account,
  p: { folder: string; since?: string; before?: string; newslettersOnly: boolean; maxMessages: number },
) {
  const criteria: SearchObject = {};
  if (p.newslettersOnly) criteria.header = { "list-unsubscribe": true };
  if (p.since) criteria.since = toDate(p.since, "since");
  if (p.before) criteria.before = toDate(p.before, "before");
  if (Object.keys(criteria).length === 0) criteria.all = true;

  return withMailbox(account, p.folder, async (client) => {
    let oldest: Date | undefined;
    let found = (await client.search(criteria, { uid: true })) || [];
    // Some servers (Yahoo) answer a header-existence search with nothing. Then
    // scan everything and keep the messages that carry the header ourselves.
    let filterLocally = false;
    if (p.newslettersOnly && found.length === 0) {
      const { header: _header, ...rest } = criteria;
      found = (await client.search(Object.keys(rest).length ? rest : { all: true }, { uid: true })) || [];
      filterLocally = true;
    }
    const uids = found.sort((a, b) => a - b);
    // The local scan downloads whole header blocks (those servers also ignore
    // requests for a single header field), so it looks at fewer messages.
    const page = uids.slice(-(filterLocally ? Math.min(p.maxMessages, LOCAL_SCAN_LIMIT) : p.maxMessages));
    const senders = new Map<string, SenderStats & { latestUid: number }>();
    let counted = 0;
    if (page.length) {
      const rows = await client.fetchAll(
        page,
        {
          uid: true,
          envelope: true,
          flags: true,
          internalDate: true,
          headers: filterLocally ? true : ["list-unsubscribe"],
        },
        { uid: true },
      );
      for (const m of rows) {
        const header = (m.headers?.toString() ?? "").replace(/\r?\n\s+/g, " ");
        const unsubscribe = /^list-unsubscribe:\s*(.+)$/im.exec(header)?.[1]?.trim();
        const received = new Date((m.internalDate ?? m.envelope?.date ?? Date.now()) as Date | string);
        if (!oldest || received < oldest) oldest = received;
        if (filterLocally && !unsubscribe) continue;
        counted += 1;
        const from = m.envelope?.from?.[0];
        const address = (from?.address ?? "unknown").toLowerCase();
        const s =
          senders.get(address) ??
          ({ address, total: 0, unread: 0, neverOpened: true, latestUid: 0 } as SenderStats & { latestUid: number });
        s.total += 1;
        if (!m.flags?.has("\\Seen")) s.unread += 1;
        if (m.uid > s.latestUid) {
          s.latestUid = m.uid;
          s.name = from?.name || s.name;
          const when = m.envelope?.date ?? m.internalDate;
          s.latest = when ? new Date(when as Date | string).toISOString().slice(0, 10) : undefined;
          s.latestSubject = m.envelope?.subject;
          s.unsubscribe = unsubscribe ? unsubscribe.slice(0, 300) : undefined;
        }
        senders.set(address, s);
      }
    }
    const list = [...senders.values()]
      .map(({ latestUid: _latestUid, ...s }) => ({ ...s, neverOpened: s.unread === s.total }))
      .sort((a, b) => b.total - a.total);
    return {
      /** Messages scanned, and how many of those were counted (bulk mail when filtering). */
      matched: filterLocally ? counted : uids.length,
      analysed: page.length,
      truncated: uids.length > page.length,
      /** Date of the oldest message looked at; pass it as `before` to continue further back. */
      oldestAnalysed: oldest?.toISOString().slice(0, 10),
      senders: list,
    };
  });
}

export type FullEmail = Summary & {
  cc?: string;
  replyTo?: string;
  text: string;
  truncated: boolean;
  attachments: { filename?: string; contentType: string; size: number }[];
};

export async function readEmail(
  account: Account,
  folder: string,
  uid: number,
  maxChars: number,
): Promise<FullEmail> {
  return withMailbox(account, folder, async (client) => {
    const msg = await client.fetchOne(
      String(uid),
      {
        uid: true,
        envelope: true,
        flags: true,
        internalDate: true,
        source: { start: 0, maxLength: MAX_SOURCE_BYTES },
      },
      { uid: true },
    );
    if (!msg || !msg.source) throw new Error(`no message with uid ${uid} in ${folder}`);
    const parsed = await simpleParser(msg.source);
    const body = (parsed.text ?? "").trim();
    const one = (v: typeof parsed.cc) => (Array.isArray(v) ? v.map((x) => x.text).join(", ") : v?.text);
    return {
      ...summarize(msg),
      cc: one(parsed.cc),
      replyTo: parsed.replyTo?.text,
      text: body.slice(0, maxChars),
      truncated: body.length > maxChars || msg.source.length >= MAX_SOURCE_BYTES,
      attachments: parsed.attachments.map((a) => ({
        filename: a.filename,
        contentType: a.contentType,
        size: a.size,
      })),
      hasAttachments: parsed.attachments.length > 0,
    };
  });
}

export async function markEmails(
  account: Account,
  folder: string,
  uids: number[],
  change: { read?: boolean; flagged?: boolean },
) {
  return withMailbox(account, folder, async (client) => {
    const set = async (flag: string, on: boolean | undefined) => {
      if (on === undefined) return;
      if (on) await client.messageFlagsAdd(uids, [flag], { uid: true });
      else await client.messageFlagsRemove(uids, [flag], { uid: true });
    };
    await set("\\Seen", change.read);
    await set("\\Flagged", change.flagged);
    return { updated: uids.length };
  });
}

/** Turns "trash" / "archive" / "spam" into this mailbox's real folder path. */
async function resolveDestination(client: ImapFlow, destination: string) {
  const special: Record<string, [string, string[]]> = {
    trash: ["\\Trash", ["trash", "deleted", "deleted items", "bin"]],
    archive: ["\\Archive", ["archive", "[gmail]/all mail"]],
    spam: ["\\Junk", ["spam", "junk", "bulk", "bulk mail"]],
  };
  const key = destination.toLowerCase();
  if (!special[key]) return destination;
  // Gmail has no \Archive folder; "All Mail" plays that part.
  const [use, names] = special[key];
  const boxes = await client.list();
  const hit =
    boxes.find((b) => b.specialUse === use) ??
    (key === "archive" ? boxes.find((b) => b.specialUse === "\\All") : undefined) ??
    boxes.find((b) => names.includes(b.path.toLowerCase()));
  if (!hit) throw new Error(`this account has no ${key} folder; pass an exact folder path instead`);
  return hit.path;
}

/** UIDs sent to the server in one command, to keep command lines short. */
const UID_CHUNK = 500;

/** The part of an IMAP client that moving needs, so tests can pass a fake. */
export type MoveClient = {
  search(query: SearchObject, options: { uid: true }): Promise<number[] | false | undefined>;
  messageMove(range: number[], destination: string, options: { uid: true }): Promise<unknown>;
  noop(): Promise<void>;
};

const nMessages = (n: number) => `${n} message${n === 1 ? "" : "s"}`;

/** Which of `uids` are in the open folder right now. */
async function uidsInFolder(client: MoveClient, uids: number[]): Promise<Set<number>> {
  const present = new Set<number>();
  for (let i = 0; i < uids.length; i += UID_CHUNK) {
    const found = await client.search({ uid: uids.slice(i, i + UID_CHUNK).join(",") }, { uid: true });
    // `false` means the search itself failed. Reading that as "nothing left"
    // would report a move that never happened, so stop instead.
    if (!Array.isArray(found)) {
      throw new Error("the mail server did not answer when asked which messages are in the folder");
    }
    for (const uid of found) present.add(uid);
  }
  return present;
}

export type MoveOutcome = {
  /** Distinct UIDs asked for. */
  requested: number;
  /** Confirmed gone from the folder after the move. */
  moved: number[];
  /** Not in the folder to begin with: a wrong UID, or moved already. */
  notFound: number[];
  /** Still in the folder after the move and one retry. */
  notMoved: number[];
  /** How many of them needed the second try. */
  retried: number;
  /** True if the server openly refused a move command (it answered NO). */
  refused: boolean;
};

/**
 * Moves messages out of the open folder, then checks which of them really
 * left. A server can answer OK and move nothing (seen with Gmail), so its
 * answer proves nothing on its own. Whatever is still there gets one more try
 * before it is reported as not moved.
 */
export async function moveVerified(client: MoveClient, uids: number[], target: string): Promise<MoveOutcome> {
  const unique = [...new Set(uids)];
  const before = await uidsInFolder(client, unique);
  const notFound = unique.filter((uid) => !before.has(uid));
  let pending = unique.filter((uid) => before.has(uid));
  let retried = 0;
  let refused = false;
  for (let attempt = 1; attempt <= 2 && pending.length > 0; attempt++) {
    if (attempt === 2) {
      retried = pending.length;
      await client.noop(); // lets the server bring this session up to date first
    }
    for (let i = 0; i < pending.length; i += UID_CHUNK) {
      // An OK proves nothing (the check below decides), but a refusal is worth reporting.
      const res = await client.messageMove(pending.slice(i, i + UID_CHUNK), target, { uid: true });
      if (res === false) refused = true;
    }
    let still: Set<number>;
    try {
      still = await uidsInFolder(client, pending);
    } catch (err) {
      throw new Error(
        `the move to "${target}" was sent, but checking the result failed (${explainError(err)}). Search the folder to see what is left`,
      );
    }
    pending = pending.filter((uid) => still.has(uid));
  }
  const left = new Set(pending);
  return {
    requested: unique.length,
    moved: unique.filter((uid) => before.has(uid) && !left.has(uid)),
    notFound,
    notMoved: pending,
    retried,
    refused,
  };
}

/**
 * What a move tool answers. If messages were there and not one of them left,
 * that is an error, never a success with a count.
 */
export function summarizeMove(o: MoveOutcome, folder: string, target: string) {
  if (o.moved.length === 0 && o.notMoved.length > 0) {
    const n = nMessages(o.notMoved.length);
    throw new Error(
      o.refused
        ? `nothing moved: the server refused to move ${n} to "${target}", so they are all still in ${folder}. Check that the destination folder exists`
        : `nothing moved: the server answered OK twice, but all ${n} are still in ${folder}. Try again in a few minutes`,
    );
  }
  const problems: string[] = [];
  if (o.notMoved.length) problems.push(`Still in ${folder}: ${nMessages(o.notMoved.length)} (notMoved), move them again`);
  if (o.notFound.length) problems.push(`Not in ${folder} to begin with: ${nMessages(o.notFound.length)} (notFound)`);
  return {
    moved: o.moved.length,
    ...(o.notMoved.length ? { notMoved: o.notMoved } : {}),
    ...(o.notFound.length ? { notFound: o.notFound } : {}),
    ...(o.retried ? { retried: o.retried } : {}),
    ...(problems.length ? { warning: `${o.moved.length} of ${nMessages(o.requested)} moved. ${problems.join(". ")}.` } : {}),
  };
}

export type MoveMatchingParams = {
  folder: string;
  /** Exact sender address, or "@domain" for every address at that domain. */
  from: string;
  since?: string;
  before?: string;
  unreadOnly: boolean;
  destination: string;
  dryRun: boolean;
  max: number;
};

/**
 * Moves every message from one sender that matches the filters. The server's
 * own FROM search can be fuzzy, so each hit is re-checked against the real
 * sender address before anything moves. With `dryRun` it only counts.
 */
export async function moveMatching(account: Account, p: MoveMatchingParams) {
  const wanted = p.from.trim().toLowerCase();
  if (!/^[^@\s]*@[^@\s]+\.[^@\s]+$/.test(wanted)) {
    throw new Error("`from` must be a full address (news@example.com) or a domain (@example.com)");
  }
  const criteria: SearchObject = { from: wanted };
  if (p.since) criteria.since = toDate(p.since, "since");
  if (p.before) criteria.before = toDate(p.before, "before");
  if (p.unreadOnly) criteria.seen = false;

  return withMailbox(account, p.folder, async (client) => {
    const found = ((await client.search(criteria, { uid: true })) || []).sort((a, b) => a - b);
    const rows = found.length
      ? await client.fetchAll(found, { uid: true, envelope: true, internalDate: true }, { uid: true })
      : [];
    const hits = rows.filter((m) => {
      const address = (m.envelope?.from?.[0]?.address ?? "").toLowerCase();
      return wanted.startsWith("@") ? address.endsWith(wanted) : address === wanted;
    });
    const day = (m: FetchMessageObject) =>
      new Date((m.internalDate ?? m.envelope?.date ?? 0) as Date | string).toISOString().slice(0, 10);
    const batch = hits.slice(0, p.max);
    const result = {
      from: wanted,
      matched: hits.length,
      moved: 0,
      remaining: hits.length - batch.length,
      dryRun: p.dryRun,
      destination: p.destination,
      oldest: hits.length ? day(hits[0]) : undefined,
      newest: hits.length ? day(hits[hits.length - 1]) : undefined,
      sampleSubjects: hits.slice(-3).map((m) => m.envelope?.subject ?? ""),
    };
    if (p.dryRun || batch.length === 0) return result;

    const target = await resolveDestination(client, p.destination);
    const outcome = await moveVerified(client, batch.map((m) => m.uid), target);
    return {
      ...result,
      ...summarizeMove(outcome, p.folder, target),
      remaining: result.remaining + outcome.notMoved.length,
      destination: target,
    };
  });
}

export async function moveEmails(
  account: Account,
  folder: string,
  uids: number[],
  destination: string,
) {
  return withMailbox(account, folder, async (client) => {
    const target = await resolveDestination(client, destination);
    const outcome = await moveVerified(client, uids, target);
    const { moved, ...details } = summarizeMove(outcome, folder, target);
    return { moved, requested: outcome.requested, destination: target, ...details };
  });
}

export type Outgoing = {
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  body: string;
  /** When set, the message is threaded as a reply to this one. */
  replyTo?: { folder: string; uid: number };
};

async function compose(account: Account, out: Outgoing) {
  let subject = out.subject ?? "";
  let inReplyTo: string | undefined;
  let references: string[] | undefined;

  if (out.replyTo) {
    const { folder, uid } = out.replyTo;
    const original = await withMailbox(account, folder, (client) =>
      client.fetchOne(String(uid), { uid: true, envelope: true, headers: ["references"] }, { uid: true }),
    );
    if (!original) throw new Error(`no message with uid ${uid} in ${folder} to reply to`);
    inReplyTo = original.envelope?.messageId;
    const prior = (original.headers?.toString() ?? "")
      .replace(/^references:/i, "")
      .split(/\s+/)
      .filter((s) => s.startsWith("<"));
    references = [...prior, ...(inReplyTo ? [inReplyTo] : [])];
    if (!subject) {
      const s = original.envelope?.subject ?? "";
      subject = /^re:/i.test(s) ? s : `Re: ${s}`;
    }
  }

  return {
    from: account.name ? { name: account.name, address: account.email } : account.email,
    to: out.to,
    cc: out.cc,
    bcc: out.bcc,
    subject,
    text: out.body,
    inReplyTo,
    references,
  };
}

export async function createDraft(account: Account, out: Outgoing) {
  const mail = await compose(account, out);
  const raw = await new MailComposer({ ...mail, keepBcc: true } as never).compile().build();
  return withImap(account, async (client) => {
    const drafts = await findSpecialFolder(client, "\\Drafts", ["drafts", "draft", "[gmail]/drafts"]);
    const res = await client.append(drafts, raw, ["\\Draft", "\\Seen"]);
    if (!res) throw new Error("the server refused the draft");
    return { folder: drafts, uid: res.uid, subject: mail.subject };
  });
}

export async function sendEmail(account: Account, out: Outgoing) {
  const mail = await compose(account, out);
  const auth = account.oauth
    ? { type: "OAuth2" as const, user: account.email, accessToken: await getAccessToken(account) }
    : { user: account.email, pass: account.password! };
  const transport = nodemailer.createTransport({
    host: account.smtp.host,
    port: account.smtp.port,
    secure: account.smtp.secure,
    auth,
  } as never);
  try {
    const info = await transport.sendMail(mail);
    return {
      messageId: info.messageId as string,
      accepted: info.accepted as string[],
      rejected: info.rejected as string[],
      subject: mail.subject,
    };
  } finally {
    transport.close();
  }
}
