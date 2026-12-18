import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { cfg } from "./config.js";
import { logBounce, recordReply, statusFromClass } from "./core.js";
import type { Ctx } from "./ctx.js";
import { todayIso } from "./ctx.js";
import { classifyReply } from "./gemini.js";
import type { Prospect } from "./repo.js";

export interface InboundMail { messageId: string; from: string; subject: string; text: string }
export type MailVerdict = { type: "reply"; id: string } | { type: "bounce"; id: string; email: string } | { type: "ignore" };

const emailChannel = (p: Prospect): string | null => p.channel.match(/^email\s*:\s*(\S+@\S+)$/i)?.[1].toLowerCase() ?? null;

/** Removes quoted history so the classifier only sees what the person actually wrote. */
export function newestPart(text: string): string {
  const out: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (/^>/.test(line) || /^On .{5,120} wrote:$/i.test(line.trim()) || /^-{2,}\s*Original Message/i.test(line.trim())) break;
    out.push(line);
  }
  return out.join("\n").trim();
}

export function judgeMail(m: InboundMail, prospects: Prospect[]): MailVerdict {
  const from = m.from.toLowerCase();
  const isBounce = /mailer-daemon|postmaster/.test(from) || /undeliver|delivery status|failure notice|returned mail|delivery has failed/i.test(m.subject);
  if (isBounce) {
    for (const addr of [...m.text.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((x) => x[0].toLowerCase())) {
      const p = prospects.find((x) => emailChannel(x) === addr);
      if (p) return { type: "bounce", id: p.id, email: addr };
    }
    return { type: "ignore" };
  }
  const p = prospects.find((x) => emailChannel(x) === from);
  return p ? { type: "reply", id: p.id } : { type: "ignore" };
}

export interface MailActivity { id: string; kind: "reply" | "bounce"; note: string }

export async function applyMail(ctx: Ctx, m: InboundMail): Promise<MailActivity | null> {
  const v = judgeMail(m, await ctx.ws.all());
  if (v.type === "ignore") return null;
  if (v.type === "bounce") { await logBounce(ctx, v.id, "mailbox"); return { id: v.id, kind: "bounce", note: `Bounce notice for ${v.email}` }; }
  const body = newestPart(m.text).slice(0, 1500);
  const c = await classifyReply(body);
  const p = (await ctx.ws.get(v.id))!;
  if (c === "auto_reply") {
    await ctx.ws.set(v.id, { convo: `${p.convo ? p.convo + "\n" : ""}${todayIso()}: automatic email reply received (not counted as a reply)` });
    return { id: v.id, kind: "reply", note: "automatic reply, not counted" };
  }
  await ctx.store.events.append({ id: v.id, email: m.from.toLowerCase(), event: "reply", source: "mailbox" });
  const status = statusFromClass(c);
  if (status) await recordReply(ctx, v.id, status, `Email reply: ${body.slice(0, 200)}`);
  else await ctx.ws.set(v.id, { convo: `${p.convo ? p.convo + "\n" : ""}${todayIso()}: email reply needs a human look: ${body.slice(0, 200)}` });
  return { id: v.id, kind: "reply", note: status ?? "needs a human look" };
}

export const mailboxConfigured = (): boolean => !!(cfg.imap.host && cfg.imap.user && cfg.imap.pass);

/** Reads the last 14 days of mail (read-only) and logs replies and bounces. Not tested against a live mailbox. */
export async function checkMailbox(ctx: Ctx): Promise<MailActivity[]> {
  if (!mailboxConfigured()) throw new Error("IMAP is not configured (IMAP_HOST, IMAP_USER, IMAP_PASS)");
  const client = new ImapFlow({ host: cfg.imap.host, port: cfg.imap.port, secure: cfg.imap.port === 993, auth: { user: cfg.imap.user, pass: cfg.imap.pass }, logger: false });
  await client.connect();
  const collected: InboundMail[] = [];
  const done = new Set((await ctx.store.kv.get<string[]>("mail_processed")) ?? []);
  const lock = await client.getMailboxLock(cfg.imap.folder);
  try {
    for await (const msg of client.fetch({ since: new Date(Date.now() - 14 * 86_400_000) }, { envelope: true, source: true })) {
      const key = msg.envelope?.messageId ?? `uid-${msg.uid}`;
      if (done.has(key) || !msg.source) continue;
      const parsed = await simpleParser(msg.source);
      collected.push({ messageId: key, from: parsed.from?.value[0]?.address ?? "", subject: parsed.subject ?? "", text: parsed.text ?? "" });
    }
  } finally { lock.release(); await client.logout(); }
  const activity: MailActivity[] = [];
  for (const m of collected) {
    const a = await applyMail(ctx, m);
    done.add(m.messageId);
    if (a) activity.push(a);
  }
  await ctx.store.kv.set("mail_processed", [...done].slice(-2000));
  return activity;
}
