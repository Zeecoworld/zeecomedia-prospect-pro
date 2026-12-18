import { z } from "zod";
import { dailyRun, runAgent } from "./agent.js";
import { closeStale, createDraft, eligibleForFirst } from "./core.js";
import { todayIso, type Ctx } from "./ctx.js";
import { discover } from "./discovery.js";
import { dueFollowUps } from "./followups.js";
import { checkMailbox } from "./mailbox.js";
import { researchProspect } from "./research.js";
import { sendAllApprovedEmails } from "./sender.js";

export const TASKS = ["daily", "agent", "mail", "discover", "research", "draft", "followups", "send_emails"] as const;
export type Task = (typeof TASKS)[number];

/** Runs one long task. `deadline` is an epoch-ms time the task must finish before (background functions stop at 15 minutes). */
export async function runTask(ctx: Ctx, task: Task, params: Record<string, unknown>, deadline: number): Promise<unknown> {
  switch (task) {
    case "daily": return { report: await dailyRun(ctx, deadline) };
    case "agent": { const r = await runAgent(ctx, String(params.goal ?? "Run today's pipeline within the quotas and report."), deadline); return { report: r.report, ...r.budget }; }
    case "mail": return { activity: await checkMailbox(ctx) };
    case "discover": {
      const p = z.object({ query: z.string().min(3), country: z.string().optional(), platform: z.enum(["instagram", "facebook", "tiktok", "x", "linkedin"]).optional(), count: z.number().min(1).max(8).default(5) }).parse(params);
      return discover(ctx.ws, p);
    }
    case "research": {
      const all = await ctx.ws.all();
      const ids = Array.isArray(params.ids) ? (params.ids as string[]) : all.filter((p) => p.researchStatus === "Not Started").map((p) => p.id);
      const done: Array<{ id: string; score?: number; error?: string }> = [];
      for (const id of ids.slice(0, Number(params.limit ?? 10))) {
        if (Date.now() > deadline - 30_000) break;
        try { done.push({ id, score: (await researchProspect(ctx.ws, id)).score }); } catch (e) { done.push({ id, error: (e as Error).message }); }
      }
      return { done };
    }
    case "draft": {
      const have = new Set((await ctx.store.drafts.all()).map((d) => d.id));
      const ids = Array.isArray(params.ids) ? new Set(params.ids as string[]) : null;
      const pool = (await ctx.ws.all()).filter((p) => (ids ? ids.has(p.id) : eligibleForFirst(p, have.has(p.id), Boolean(params.includeResearched))));
      const out: Array<{ id: string; channel?: string; error?: string }> = [];
      for (const p of pool.slice(0, Number(params.limit ?? 10))) {
        if (Date.now() > deadline - 30_000) break;
        try { out.push({ id: p.id, channel: (await createDraft(ctx, p, "first")).channel }); } catch (e) { out.push({ id: p.id, error: (e as Error).message }); }
      }
      return { drafted: out };
    }
    case "followups": {
      const closed = (await closeStale(ctx)).map((p) => p.id);
      const have = new Set((await ctx.store.drafts.all()).map((d) => d.id));
      const out: Array<{ id: string; followUp: number; error?: string }> = [];
      for (const { prospect: p, slot } of dueFollowUps(await ctx.ws.all(), todayIso()).filter((x) => !have.has(x.prospect.id))) {
        if (Date.now() > deadline - 30_000) break;
        try { await createDraft(ctx, p, `followup${slot.n}` as "followup1"); out.push({ id: p.id, followUp: slot.n }); } catch (e) { out.push({ id: p.id, followUp: slot.n, error: (e as Error).message }); }
      }
      return { closed, drafted: out };
    }
    case "send_emails": return sendAllApprovedEmails(ctx, deadline);
  }
}
