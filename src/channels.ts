import nodemailer from "nodemailer";
import { brevoConfigured, sendBrevoEmail } from "./brevo.js";
import { cfg } from "./config.js";
import { todayIso, type Ctx } from "./ctx.js";
import type { Prospect } from "./repo.js";
import type { DraftKind } from "./store.js";

export type ResolvedChannel = { kind: "email"; to: string } | { kind: "assisted"; platform: string; url: string };

const PLATFORM_RE = /(instagram|facebook|tiktok|linkedin|twitter|\bx\b)/i;

/**
 * Outreach Channel field:
 *   email:someone@business.com  -> sent by email after approval
 *   instagram | facebook | tiktok | x | linkedin  -> assisted send (the dashboard copies it; you paste and press send)
 * Blank means the prospect's own platform.
 */
export function resolveChannel(p: Prospect): ResolvedChannel {
  const c = p.channel.trim();
  const m = c.match(/^email\s*:\s*([^\s@]+@[^\s@]+\.[^\s@]+)$/i);
  if (m) return { kind: "email", to: m[1].toLowerCase() };
  const platform = (c.match(PLATFORM_RE)?.[1] ?? p.platform.match(PLATFORM_RE)?.[1] ?? p.platform).toLowerCase();
  const url = p.profile.startsWith("http") ? p.profile.split(" ")[0] : "";
  return { kind: "assisted", platform: platform === "twitter" ? "x" : platform, url };
}

export function channelEnabled(ch: ResolvedChannel): boolean {
  return cfg.channelsEnabled[ch.kind === "email" ? "email" : ch.platform] !== false;
}

export function profileLinks(): string[] {
  const link = (v: string, base: string) => (!v ? "" : /^https?:\/\//i.test(v) ? v : `${base}${v.replace(/^@/, "")}`);
  const p = cfg.profiles;
  return [link(p.instagram, "https://instagram.com/"), link(p.facebook, "https://facebook.com/"), link(p.tiktok, "https://tiktok.com/@"), link(p.x, "https://x.com/"), link(p.linkedin, "https://linkedin.com/")].filter(Boolean);
}

export function emailFooter(): string {
  const lines = ["--", `${cfg.senderName}, ${cfg.companyName}`];
  if (cfg.companyAddress) lines.push(cfg.companyAddress);
  lines.push(cfg.website);
  if (cfg.signatureHandles) lines.push(...profileLinks());
  lines.push('If you would rather not hear from me, just reply "stop" and I will not contact you again.');
  return "\n\n" + lines.join("\n");
}

/** Cold first-touch email must come from your own mailbox; Brevo is for warm email only. */
export const providerFor = (kind: DraftKind): "smtp" | "brevo" => (kind === "warm" && brevoConfigured() ? "brevo" : "smtp");

export function emailReadyProblems(kind: DraftKind = "first"): string[] {
  const problems: string[] = [];
  if (providerFor(kind) === "brevo") { if (!cfg.brevo.apiKey) problems.push("BREVO_API_KEY is missing"); }
  else if (!cfg.smtp.host || !cfg.smtp.user || !cfg.smtp.pass) problems.push("SMTP settings for your own mailbox are missing (cold email is not sent through Brevo)");
  if (!cfg.senderName) problems.push("sender name is missing (Settings)");
  if (!cfg.companyAddress) problems.push("company postal address is missing (Settings)");
  return problems;
}

export interface EmailReceipt { provider: "smtp" | "brevo"; messageId?: string }

export async function deliverEmail(ctx: Ctx, kind: DraftKind, to: string, subject: string, body: string): Promise<EmailReceipt> {
  const problems = emailReadyProblems(kind);
  if (problems.length) throw new Error(problems.join("; "));
  if (await ctx.store.suppression.has(to)) throw new Error(`${to} has opted out`);
  if ((await ctx.store.outbox.emailsSentOn(todayIso())) >= cfg.maxEmailsPerDay) throw new Error(`Daily email cap reached (${cfg.maxEmailsPerDay}). Raise it in Settings if your domain is warmed up.`);
  const text = body + emailFooter();
  if (providerFor(kind) === "brevo") return { provider: "brevo", messageId: await sendBrevoEmail({ to, subject, text, tags: ["zeecomedia", kind] }) };
  const transport = nodemailer.createTransport({ host: cfg.smtp.host, port: cfg.smtp.port, secure: cfg.smtp.secure, auth: { user: cfg.smtp.user, pass: cfg.smtp.pass } });
  const info = await transport.sendMail({
    from: `"${cfg.senderName}" <${cfg.smtp.user}>`, to, subject, text,
    replyTo: cfg.replyTo || undefined,
    headers: cfg.replyTo ? { "List-Unsubscribe": `<mailto:${cfg.replyTo}?subject=stop>` } : undefined,
  });
  return { provider: "smtp", messageId: info.messageId };
}

/** Which of your own accounts a DM should be sent from. */
export function sendFromHint(platform: string): string {
  const h = cfg.profiles[platform];
  return h ? `Send it from your ${platform} account: ${h}` : `Send it from your ${platform} business account (add it in Settings).`;
}
