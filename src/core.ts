import { channelEnabled, resolveChannel } from "./channels.js";
import type { BrevoOutcome } from "./brevo.js";
import { cfg, requireLlm } from "./config-guards.js";
import { addDays, hasPlaceholder, todayIso, type Ctx } from "./ctx.js";
import { ENGAGED, SLOTS, isActive, staleProspects } from "./followups.js";
import { generateDraft, type ReplyClass } from "./gemini.js";
import type { Prospect } from "./repo.js";
import type { Draft, DraftKind } from "./store.js";

const WARM = new Set(["Positive", "Needs More Information", "Call Booked"]);
export const RESPONSE_STATUSES = ["Awaiting Response", "Positive", "Needs More Information", "Call Booked", "Not Interested", "No Response"] as const;
export type ResponseStatus = (typeof RESPONSE_STATUSES)[number];

export function eligibleForFirst(p: Prospect, hasDraft: boolean, includeResearched = false): boolean {
  const researchOk = p.researchStatus === "Qualified" || (includeResearched && p.researchStatus === "Researched");
  return researchOk && ["", "Not Started", "Drafting"].includes(p.pitch) && !hasDraft;
}

export async function createDraft(ctx: Ctx, p: Prospect, kind: DraftKind, context?: string): Promise<Draft> {
  requireLlm();
  if (!cfg.senderName) throw new Error("Add your name in Settings first (sender name).");
  const ch = resolveChannel(p);
  if (!channelEnabled(ch)) throw new Error("this channel is switched off in Settings");
  if (ch.kind === "email" && (await ctx.store.suppression.has(ch.to))) throw new Error(`${ch.to} has opted out`);
  const g = await generateDraft({
    prospect: p, kind, context,
    channel: ch.kind === "email" ? "email" : "dm",
    platformLabel: ch.kind === "email" ? "email" : ch.platform,
    previousMessage: (await ctx.store.outbox.last(p.id))?.message,
  });
  const draft: Draft = {
    id: p.id, kind, channel: ch.kind === "email" ? `email:${ch.to}` : ch.platform,
    subject: ch.kind === "email" ? g.subject : undefined, message: g.message, factsUsed: g.factsUsed, needsHuman: g.needsHuman,
    context, approved: false, createdAt: new Date().toISOString(),
  };
  await ctx.store.drafts.put(draft);
  if (kind === "first") await ctx.ws.set(p.id, { pitch: "Drafting", angle: g.factsUsed.join("; ") });
  else if (kind !== "warm") await ctx.ws.set(p.id, { [SLOTS[Number(kind.slice(-1)) - 1].s]: "Due" });
  return draft;
}

export async function approveDraft(ctx: Ctx, id: string, editedMessage?: string): Promise<Draft> {
  const d = await ctx.store.drafts.get(id);
  if (!d) throw new Error(`No draft for ${id}`);
  const message = (editedMessage ?? d.message).trim();
  if (!message) throw new Error("The message is empty");
  if (hasPlaceholder(message)) throw new Error("The message still contains a [placeholder]. Replace it with a real detail first.");
  const approved: Draft = { ...d, message, approved: true, approvedAt: new Date().toISOString(), approvedBy: ctx.actor };
  await ctx.store.drafts.put(approved);
  if (d.kind === "first") await ctx.ws.set(id, { pitch: "Ready to Send", next: "Send Pitch", nextDate: todayIso() });
  await ctx.store.activity.log(ctx.actor, "approved message", id, d.kind);
  return approved;
}

export async function editDraft(ctx: Ctx, id: string, message: string, subject?: string): Promise<Draft> {
  const d = await ctx.store.drafts.get(id);
  if (!d) throw new Error(`No draft for ${id}`);
  const next: Draft = { ...d, message: message.trim(), subject: subject ?? d.subject, approved: false, approvedAt: undefined, approvedBy: undefined };
  await ctx.store.drafts.put(next);
  if (d.kind === "first" && d.approved) await ctx.ws.set(id, { pitch: "Drafting" });
  return next;
}

export async function discardDraft(ctx: Ctx, id: string): Promise<void> {
  const d = await ctx.store.drafts.get(id);
  if (!d) return;
  await ctx.store.drafts.remove(id);
  if (d.kind === "first") await ctx.ws.set(id, { pitch: "Not Started" });
  await ctx.store.activity.log(ctx.actor, "discarded draft", id, d.kind);
}

/** Re-checks the live record right before sending. Returns a reason to skip, or null if safe. */
export async function sendBlocker(ctx: Ctx, p: Prospect, d: Draft): Promise<string | null> {
  if (!d.approved) return "not approved";
  if (hasPlaceholder(d.message)) return "contains a placeholder";
  if (d.kind === "first" && p.pitch !== "Ready to Send") return `Pitch Status is "${p.pitch}", not "Ready to Send"`;
  if (d.kind === "warm" && !WARM.has(p.response)) return "warm messages are only for people who have replied positively or asked for details";
  if (d.kind !== "first" && d.kind !== "warm" && !isActive(p)) return "prospect has replied or is no longer active";
  const ch = resolveChannel(p);
  if (!channelEnabled(ch)) return "this channel is switched off in Settings";
  if (ch.kind === "email") {
    if (await ctx.store.suppression.has(ch.to)) return "email address opted out";
    const paused = await ctx.store.pause.get();
    if (paused) return `email sending is paused: ${paused.reason}`;
  }
  return null;
}

export async function markSent(ctx: Ctx, p: Prospect, d: Draft, method: "email" | "assisted", to?: string, info: { provider?: "smtp" | "brevo"; messageId?: string } = {}): Promise<void> {
  const today = todayIso();
  await ctx.store.outbox.append({ id: p.id, kind: d.kind, channel: d.channel, to, subject: d.subject, message: d.message, method, provider: info.provider, messageId: info.messageId, sentBy: ctx.actor });
  if (d.kind === "warm") {
    await ctx.ws.set(p.id, { last: today, convo: `${p.convo ? p.convo + "\n" : ""}${today}: warm ${method === "email" ? "email" : "message"} sent` });
  } else if (d.kind === "first") {
    const fu1 = addDays(today, cfg.firstFollowUpDays);
    await ctx.ws.set(p.id, { pitch: "Sent", first: today, last: today, response: "Awaiting Response", fu1d: fu1, fu1s: "Not Due", next: "Follow Up", nextDate: fu1, channel: d.channel });
  } else {
    const n = Number(d.kind.slice(-1));
    const patch: Record<string, string> = { [SLOTS[n - 1].s]: "Sent", last: today };
    if (n < 3) {
      const when = addDays(today, cfg.nextFollowUpDays);
      patch[SLOTS[n].d] = when; patch[SLOTS[n].s] = "Not Due"; patch.next = "Follow Up"; patch.nextDate = when;
    } else { patch.next = "Close Opportunity"; patch.nextDate = addDays(today, cfg.nextFollowUpDays); }
    await ctx.ws.set(p.id, patch);
  }
  await ctx.store.drafts.remove(p.id);
  await ctx.store.activity.log(ctx.actor, method === "email" ? "sent email" : "marked as sent", p.id, d.kind);
}

export const statusFromClass = (c: ReplyClass): ResponseStatus | null =>
  ({ positive: "Positive", needs_info: "Needs More Information", not_interested: "Not Interested", auto_reply: null, other: null } as Record<ReplyClass, ResponseStatus | null>)[c];

export async function recordReply(ctx: Ctx, id: string, status: ResponseStatus, note?: string): Promise<void> {
  const p = await ctx.ws.get(id);
  if (!p) throw new Error(`Prospect ${id} not found`);
  const today = todayIso();
  const stamp = `${today}: ${note ?? status}`;
  const patch: Record<string, string> = { response: status, last: today, convo: p.convo ? `${p.convo}\n${stamp}` : stamp };
  if (ENGAGED.has(status)) for (const s of SLOTS) if (!["Sent", "Replied"].includes(p[s.s])) patch[s.s] = "Not Needed";
  if (status === "Not Interested") { patch.pitch = "Not Interested"; patch.next = "No Further Action"; patch.nextDate = ""; patch.outcome = "Not interested"; }
  else if (status === "Call Booked") { patch.next = "Book Call"; patch.nextDate = today; }
  else if (status === "Positive" || status === "Needs More Information") { patch.pitch = "Replied"; patch.next = "Reply"; patch.nextDate = today; }
  await ctx.ws.set(id, patch);
  await ctx.store.activity.log(ctx.actor, `logged reply: ${status}`, id, note ?? "");
}

export async function closeStale(ctx: Ctx): Promise<Prospect[]> {
  const stale = staleProspects(await ctx.ws.all(), todayIso());
  for (const p of stale) await ctx.ws.set(p.id, { pitch: "No Response", response: "No Response", next: "No Further Action", nextDate: "", outcome: "No response after first message and 3 follow-ups" });
  return stale;
}

export async function logSeen(ctx: Ctx, id: string): Promise<void> {
  const p = await ctx.ws.get(id);
  if (!p) throw new Error(`Prospect ${id} not found`);
  await ctx.store.events.append({ id, event: "seen_manual", source: "manual" });
  await ctx.ws.set(id, { convo: `${p.convo ? p.convo + "\n" : ""}${todayIso()}: message seen by prospect (no reply yet)` });
  await ctx.store.activity.log(ctx.actor, "logged: message seen", id);
}

/** An email to this prospect bounced: suppress the address and stop contacting them. */
export async function logBounce(ctx: Ctx, id: string, source: "manual" | "mailbox" | "brevo" = "manual"): Promise<void> {
  const p = await ctx.ws.get(id);
  if (!p) throw new Error(`Prospect ${id} not found`);
  const ch = resolveChannel(p);
  if (ch.kind === "email") await ctx.store.suppression.add(ch.to);
  if (source !== "brevo") await ctx.store.events.append({ id, email: ch.kind === "email" ? ch.to : undefined, event: "hard_bounce", source: source === "mailbox" ? "mailbox" : "manual" });
  const patch: Record<string, string> = {
    response: "No Response", next: "No Further Action", nextDate: "", outcome: "Email bounced (undeliverable address)",
    convo: `${p.convo ? p.convo + "\n" : ""}${todayIso()}: email bounced`,
  };
  for (const s of SLOTS) if (!["Sent", "Replied"].includes(p[s.s])) patch[s.s] = "Not Needed";
  await ctx.ws.set(id, patch);
  await ctx.store.activity.log(ctx.actor, "logged: email bounced", id);
}

export async function applyBrevoOutcome(ctx: Ctx, o: BrevoOutcome): Promise<void> {
  if (!o.id || !(await ctx.ws.get(o.id))) return;
  if (o.event === "hard_bounce" || o.event === "blocked") await logBounce(ctx, o.id, "brevo");
  else if (o.stopConversation) await recordReply(ctx, o.id, "Not Interested", o.event === "spam" ? "Marked our email as spam" : "Unsubscribed from our email");
}

export async function summary(ctx: Ctx) {
  const all = await ctx.ws.all();
  const count = (f: (p: Prospect) => string) => { const m: Record<string, number> = {}; for (const p of all) { const k = f(p) || "(blank)"; m[k] = (m[k] ?? 0) + 1; } return m; };
  const drafts = await ctx.store.drafts.all();
  return {
    total: all.length, byResearch: count((p) => p.researchStatus), byPitch: count((p) => p.pitch), byResponse: count((p) => p.response),
    draftsWaiting: drafts.filter((d) => !d.approved).length, approvedToSend: drafts.filter((d) => d.approved).length,
    emailsSentToday: await ctx.store.outbox.emailsSentOn(todayIso()),
  };
}
