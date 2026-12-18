import crypto from "node:crypto";
import { applyBrevoOutcome, recordReply, statusFromClass } from "./core.js";
import { recordBrevoEvent } from "./brevo.js";
import { cfg } from "./config.js";
import { todayIso, type Ctx } from "./ctx.js";
import { classifyReply } from "./gemini.js";
import { evaluateHealth } from "./metrics.js";

type MetaEvent = { sender?: { id?: string }; recipient?: { id?: string }; timestamp?: number; message?: { mid?: string; text?: string; is_echo?: boolean } };
export type MetaBody = { object?: string; entry?: Array<{ messaging?: MetaEvent[] }> };

const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

export function validMetaSignature(raw: string, header: string | null): boolean {
  if (!cfg.meta.appSecret || !header) return false;
  return same("sha256=" + crypto.createHmac("sha256", cfg.meta.appSecret).update(raw).digest("hex"), header);
}

export function validSecret(provided: string | null | undefined, expected: string): boolean {
  return !!expected && !!provided && same(provided, expected);
}

async function sendAck(recipientId: string): Promise<void> {
  const text = `Thanks for your reply! This is ${cfg.senderName} from ${cfg.companyName}. I'll respond properly shortly.`;
  await fetch(`https://graph.facebook.com/${cfg.meta.graphVersion}/me/messages?access_token=${encodeURIComponent(cfg.meta.pageAccessToken)}`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipient: { id: recipientId }, messaging_type: "RESPONSE", message: { text } }),
  });
}

/** Handles inbound Instagram/Facebook messages (people replying to you). */
export async function handleMetaPayload(ctx: Ctx, body: MetaBody): Promise<number> {
  const platform = body.object === "instagram" ? "instagram" : "facebook";
  let handled = 0;
  for (const ev of (body.entry ?? []).flatMap((e) => e.messaging ?? [])) {
    const text = ev.message?.text, senderId = ev.sender?.id;
    if (!text || !senderId || ev.message?.is_echo) continue;
    const mine = [cfg.metaIds.pageId, cfg.metaIds.instagramId].filter(Boolean);
    if (mine.length && ev.recipient?.id && !mine.includes(ev.recipient.id)) continue;
    const classification = await classifyReply(text);
    const prospectId = await ctx.store.senders.get(senderId);
    let isHandled = false;
    if (prospectId && (await ctx.ws.get(prospectId))) {
      const status = statusFromClass(classification);
      if (status) await recordReply(ctx, prospectId, status, `Inbound ${platform}: ${text.slice(0, 200)}`);
      else {
        const p = (await ctx.ws.get(prospectId))!;
        await ctx.ws.set(prospectId, { convo: `${p.convo ? p.convo + "\n" : ""}${todayIso()}: ${classification} on ${platform}: ${text.slice(0, 200)}` });
      }
      isHandled = true;
    }
    await ctx.store.inbox.add({ id: ev.message?.mid ?? `${senderId}-${ev.timestamp ?? Date.now()}`, platform, senderId, text, classification, prospectId: isHandled ? prospectId : undefined, handled: isHandled, receivedAt: new Date().toISOString() });
    handled++;
    // Replying is allowed here because the person messaged us first. Skip canned replies and opt-outs.
    if (cfg.meta.autoAck && cfg.meta.pageAccessToken && !["auto_reply", "not_interested"].includes(classification)) await sendAck(senderId).catch(() => undefined);
  }
  return handled;
}

export async function handleBrevoPayload(ctx: Ctx, payloads: Array<Record<string, unknown>>): Promise<number> {
  let n = 0;
  for (const b of payloads) {
    const outcome = await recordBrevoEvent(ctx, b);
    if (outcome) { await applyBrevoOutcome(ctx, outcome); n++; }
  }
  if (n) await evaluateHealth(ctx);
  return n;
}
