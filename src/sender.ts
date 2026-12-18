import { deliverEmail, emailReadyProblems, resolveChannel } from "./channels.js";
import { cfg } from "./config.js";
import { markSent, sendBlocker } from "./core.js";
import { sleep, type Ctx } from "./ctx.js";
import { evaluateHealth } from "./metrics.js";

/** Sends one approved email draft right now. Throws with a plain reason if it must not be sent. */
export async function sendEmailDraft(ctx: Ctx, id: string): Promise<{ provider: string; to: string }> {
  const d = await ctx.store.drafts.get(id);
  const p = await ctx.ws.get(id);
  if (!d || !p) throw new Error("No approved draft for this prospect");
  const blocker = await sendBlocker(ctx, p, d);
  if (blocker) throw new Error(`Not sent: ${blocker}`);
  const ch = resolveChannel(p);
  if (ch.kind !== "email") throw new Error("This prospect's channel is not email. Set the channel to email:address first.");
  const health = await evaluateHealth(ctx);
  if (health.paused) throw new Error(`Email sending is paused: ${health.reason}. Fix the cause, then resume in Settings.`);
  const problems = emailReadyProblems(d.kind);
  if (problems.length) throw new Error(problems.join("; "));
  const receipt = await deliverEmail(ctx, d.kind, ch.to, d.subject || `A quick idea for ${p.company || p.name}`, d.message);
  await markSent(ctx, p, d, "email", ch.to, receipt);
  return { provider: receipt.provider, to: ch.to };
}

/** A person pasted the message into the app and pressed send themselves. */
export async function markDmSent(ctx: Ctx, id: string): Promise<void> {
  const d = await ctx.store.drafts.get(id);
  const p = await ctx.ws.get(id);
  if (!d || !p) throw new Error("No approved draft for this prospect");
  if (resolveChannel(p).kind === "email") throw new Error("This prospect is set to email. Use Send email, so the message really goes out and is logged once.");
  const blocker = await sendBlocker(ctx, p, d);
  if (blocker) throw new Error(`Cannot log as sent: ${blocker}`);
  await markSent(ctx, p, d, "assisted");
}

/** Sends every approved email draft that is safe to send, pausing between emails, until the time budget runs out. */
export async function sendAllApprovedEmails(ctx: Ctx, deadline: number) {
  const out: { sent: string[]; skipped: Array<{ id: string; reason: string }>; stopped?: string } = { sent: [], skipped: [] };
  const approved = (await ctx.store.drafts.all()).filter((d) => d.approved && d.channel.startsWith("email:"));
  for (const d of approved) {
    if (Date.now() + (cfg.emailDelaySeconds + 15) * 1000 > deadline && out.sent.length) { out.stopped = "Stopped to stay inside the time limit. Run again for the rest."; break; }
    try {
      await sendEmailDraft(ctx, d.id);
      out.sent.push(d.id);
      await sleep(cfg.emailDelaySeconds * 1000);
    } catch (e) {
      const reason = (e as Error).message;
      out.skipped.push({ id: d.id, reason });
      if (/paused|cap reached/.test(reason)) { out.stopped = reason; break; }
    }
  }
  return out;
}
