import { cfg } from "./config.js";
import type { Ctx } from "./ctx.js";
import type { EmailEventName } from "./store.js";

/**
 * Brevo is used for WARM email only (people who have already replied).
 * Brevo's anti-spam policy requires recipients to expect your email, so cold first-touch email goes
 * through your own mailbox (SMTP) instead.
 */
export function brevoConfigured(): boolean {
  return !!(cfg.brevo.apiKey && cfg.brevo.senderEmail);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function textToHtml(text: string): string {
  const linked = (line: string) => esc(line).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>');
  return text.split(/\n{2,}/).map((p) => `<p>${p.split("\n").map(linked).join("<br>")}</p>`).join("\n");
}

export interface BrevoSend { to: string; subject: string; text: string; tags?: string[] }

export function buildBrevoPayload(m: BrevoSend): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    sender: { name: cfg.brevo.senderName || cfg.senderName, email: cfg.brevo.senderEmail },
    to: [{ email: m.to }],
    subject: m.subject,
    textContent: m.text,
    htmlContent: `<html><body>${textToHtml(m.text)}</body></html>`,
    tags: m.tags ?? ["zeecomedia"],
  };
  if (cfg.replyTo) {
    payload.replyTo = { email: cfg.replyTo };
    payload.headers = { "List-Unsubscribe": `<mailto:${cfg.replyTo}?subject=stop>` };
  }
  return payload;
}

export async function sendBrevoEmail(m: BrevoSend): Promise<string> {
  if (!brevoConfigured()) throw new Error("Brevo is not configured (BREVO_API_KEY and BREVO_SENDER_EMAIL)");
  const res = await fetch("https://api.brevo.com/v3/smtp/email", {
    method: "POST",
    headers: { "api-key": cfg.brevo.apiKey, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(buildBrevoPayload(m)),
    signal: AbortSignal.timeout(20000),
  });
  const body = (await res.json().catch(() => ({}))) as { messageId?: string; message?: string };
  if (!res.ok) throw new Error(`Brevo rejected the email (${res.status}): ${body.message ?? "unknown error"}`);
  return body.messageId ?? "";
}

const MAP: Array<[RegExp, EmailEventName]> = [
  [/proxy/i, "proxy_open"], [/open/i, "opened"], [/click/i, "clicked"], [/deliver/i, "delivered"], [/request/i, "accepted"],
  [/hard/i, "hard_bounce"], [/soft|defer/i, "soft_bounce"], [/block|invalid/i, "blocked"], [/spam|complaint/i, "spam"], [/unsub/i, "unsubscribed"],
];
export const mapBrevoEvent = (name: string): EmailEventName | null => MAP.find(([re]) => re.test(name))?.[1] ?? null;

export interface BrevoOutcome { event: EmailEventName; id?: string; email?: string; suppress: boolean; stopConversation: boolean }

/** Records one Brevo webhook payload. Returns what happened so the caller can update the prospect. */
export async function recordBrevoEvent(ctx: Ctx, body: Record<string, unknown>): Promise<BrevoOutcome | null> {
  const event = mapBrevoEvent(String(body.event ?? body.type ?? ""));
  if (!event) return null;
  const messageId = String(body["message-id"] ?? body.messageId ?? "");
  const email = String(body.email ?? "").toLowerCase() || undefined;
  const rec = messageId ? await ctx.store.outbox.byMessageId(messageId) : undefined;
  const id = rec?.id ?? (email ? (await ctx.store.outbox.lastToAddress(email))?.id : undefined);
  const ts = typeof body.ts_event === "number" ? new Date(body.ts_event * 1000).toISOString() : undefined;
  await ctx.store.events.append({ ts, id, messageId: messageId || undefined, email, event, source: "brevo" });
  const suppress = ["hard_bounce", "blocked", "spam", "unsubscribed"].includes(event);
  if (suppress && email) await ctx.store.suppression.add(email);
  return { event, id, email, suppress, stopConversation: event === "spam" || event === "unsubscribed" };
}
