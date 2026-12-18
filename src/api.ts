import crypto from "node:crypto";
import { z } from "zod";
import { buildTodo } from "./agent.js";
import { authenticate, type Member } from "./auth.js";
import { resolveChannel } from "./channels.js";
import { cfg, DEFAULT_TARGETS, SETTING_DEFS } from "./config.js";
import { RESPONSE_STATUSES, approveDraft, createDraft, discardDraft, editDraft, logBounce, logSeen, recordReply, summary } from "./core.js";
import { createCtx, todayIso, type Ctx } from "./ctx.js";
import { getDb, type Db } from "./db.js";
import { exportWorkbook } from "./exportxlsx.js";
import { dueFollowUps } from "./followups.js";
import { TASKS } from "./jobs.js";
import { buildPerformance } from "./metrics.js";
import { PLATFORMS, type Key, type PlatformKey, type Prospect } from "./repo.js";
import { markDmSent, sendEmailDraft } from "./sender.js";

export class HttpError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

const json = (data: unknown, status = 200): Response => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const bad = (msg: string, status = 400): never => { throw new HttpError(status, msg); };

/** Fields a person may edit directly. Everything else changes only through actions that keep the pipeline consistent. */
const EDITABLE: Key[] = ["name", "company", "website", "country", "industry", "role", "notes", "channel", "proposed", "price", "budget", "convo", "outcome", "other", "followers", "topics"];
const CHANNEL_RE = /^(email:[^\s@]+@[^\s@]+\.[^\s@]+|instagram|facebook|tiktok|x|linkedin)?$/i;

/** Starts a background job: stores it, then calls the background function (which answers 202 at once). */
export async function startJob(ctx: Ctx, task: string, params: Record<string, unknown>, trigger = defaultTrigger): Promise<number> {
  if (!(TASKS as readonly string[]).includes(task)) bad("Unknown task");
  if (await ctx.store.jobs.running(task)) bad(`A "${task}" job is already running. Wait for it to finish.`, 409);
  const id = await ctx.store.jobs.create(task, params, ctx.actor);
  await trigger(id);
  return id;
}

export async function defaultTrigger(jobId: number): Promise<void> {
  if (!cfg.siteUrl) throw new HttpError(500, "SITE_URL is not set, so background jobs cannot start");
  if (!cfg.cronSecret) throw new HttpError(500, "CRON_SECRET is not set");
  const res = await fetch(`${cfg.siteUrl}/.netlify/functions/jobs-background`, {
    method: "POST", headers: { "content-type": "application/json", "x-job-secret": cfg.cronSecret }, body: JSON.stringify({ jobId }), signal: AbortSignal.timeout(10000),
  });
  if (!res.ok && res.status !== 202) throw new HttpError(502, `Could not start the background job (${res.status})`);
}

type Route = { method: string; re: RegExp; admin?: boolean; run: (a: { ctx: Ctx; m: RegExpMatchArray; req: Request; url: URL; user: Member; body: () => Promise<unknown> }) => Promise<Response | unknown> };

const ID = "([A-Za-z]{1,3}-\\d{1,6})";
const parse = <T extends z.ZodTypeAny>(schema: T, data: unknown): z.infer<T> => {
  const r = schema.safeParse(data);
  if (!r.success) bad(r.error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; "));
  return r.data;
};

/** Accepts "instagram.com/name" as well as "https://instagram.com/name" (adds https://), but rejects handles like "@name". */
const link = (what: string) => z.preprocess((v) => {
  if (typeof v !== "string") return v;
  const t = v.trim();
  return t && !t.startsWith("@") && !/^[a-z][a-z0-9+.-]*:\/\//i.test(t) && /^[^\s/]+\.[^\s/]+/.test(t) ? `https://${t}` : t;
}, z.string().url(`${what} must be a full link, for example https://www.instagram.com/yourbrand`));

const withProspect = async (ctx: Ctx, id: string): Promise<Prospect> => (await ctx.ws.get(id)) ?? bad("Prospect not found", 404);

function routes(): Route[] {
  return [
    { method: "GET", re: /^\/api\/me$/, run: async ({ user }) => user },

    {
      method: "GET", re: /^\/api\/today$/,
      run: async ({ ctx }) => {
        const all = await ctx.ws.all();
        const drafts = await ctx.store.drafts.all();
        const perf = await buildPerformance(ctx);
        const emailApproved = drafts.filter((d) => d.approved && d.channel.startsWith("email:")).length;
        return {
          counts: {
            toQualify: all.filter((p) => p.researchStatus === "Researched").length,
            toReview: drafts.filter((d) => !d.approved).length,
            emailToSend: emailApproved,
            dmToSend: drafts.filter((d) => d.approved).length - emailApproved,
            unmatchedReplies: (await ctx.store.inbox.unhandled()).length,
            followupsDue: dueFollowUps(all, todayIso()).length,
            needsReply: all.filter((p) => ["Positive", "Needs More Information"].includes(p.response) && !drafts.some((d) => d.id === p.id)).length,
            notStarted: all.filter((p) => p.researchStatus === "Not Started").length,
          },
          funnel: perf.funnel, health: perf.health,
          report: await ctx.store.reports.latest(), lastRun: await ctx.store.kv.get("last_run"),
          jobs: await ctx.store.jobs.recent(5), activity: await ctx.store.activity.recent(12),
          todo: await buildTodo(ctx), summary: await summary(ctx),
        };
      },
    },

    {
      method: "GET", re: /^\/api\/prospects$/,
      run: async ({ ctx, url }) => {
        const q = (url.searchParams.get("q") ?? "").toLowerCase();
        const f = (k: string) => url.searchParams.get(k) ?? "";
        const rows = (await ctx.ws.all()).filter((p) =>
          (!f("platform") || p.platform === f("platform")) && (!f("research") || p.researchStatus === f("research")) &&
          (!f("pitch") || p.pitch === f("pitch")) && (!f("response") || p.response === f("response")) &&
          (!q || `${p.id} ${p.name} ${p.company} ${p.country} ${p.industry}`.toLowerCase().includes(q)));
        return rows.slice(0, 1000);
      },
    },
    {
      method: "POST", re: /^\/api\/prospects$/,
      run: async ({ ctx, body }) => {
        const b = parse(z.object({
          platform: z.enum(["instagram", "facebook", "tiktok", "x", "linkedin"]), name: z.string().min(2).max(200), company: z.string().max(200).default(""),
          profile: link("Profile"), website: z.string().max(300).default(""), country: z.string().max(100).default(""), industry: z.string().max(150).default(""),
          evidence: z.string().min(5).max(1500), evurl: link("Evidence link").or(z.literal("")).default(""),
        }), await body());
        const id = await ctx.ws.add(b.platform as PlatformKey, { name: b.name, company: b.company, profile: b.profile, website: b.website, country: b.country, industry: b.industry, evidence: b.evidence, evurl: b.evurl, researchDate: todayIso(), notes: `Added by hand by ${ctx.actor} on ${todayIso()}.`, next: "Research Prospect" });
        await ctx.store.activity.log(ctx.actor, "added prospect", id, b.company || b.name);
        return { id };
      },
    },
    {
      method: "GET", re: new RegExp(`^/api/prospects/${ID}$`),
      run: async ({ ctx, m }) => {
        const p = await withProspect(ctx, m[1]);
        return { prospect: p, channel: resolveChannel(p), draft: (await ctx.store.drafts.get(p.id)) ?? null, events: await ctx.store.events.forProspect(p.id) };
      },
    },
    {
      method: "PATCH", re: new RegExp(`^/api/prospects/${ID}$`),
      run: async ({ ctx, m, body }) => {
        const p = await withProspect(ctx, m[1]);
        const raw = parse(z.record(z.string().max(5000)), await body());
        const patch: Partial<Record<Key, string>> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (!EDITABLE.includes(k as Key)) bad(`"${k}" cannot be edited directly`);
          patch[k as Key] = v;
        }
        if (patch.channel !== undefined && !CHANNEL_RE.test(patch.channel.trim())) bad("Channel must be email:address, instagram, facebook, tiktok, x or linkedin");
        await ctx.ws.set(p.id, patch);
        await ctx.store.activity.log(ctx.actor, "edited", p.id, Object.keys(patch).join(", "));
        return { ok: true };
      },
    },
    {
      method: "POST", re: new RegExp(`^/api/prospects/${ID}/qualify$`),
      run: async ({ ctx, m, body }) => {
        const p = await withProspect(ctx, m[1]);
        const b = parse(z.object({ mode: z.enum(["qualify", "disqualify", "reset"]), email: z.string().email().optional(), reason: z.string().max(400).optional() }), await body());
        if (b.mode === "qualify") await ctx.ws.set(p.id, { researchStatus: "Qualified", ...(b.email ? { channel: `email:${b.email.toLowerCase()}` } : {}) });
        else if (b.mode === "disqualify") await ctx.ws.set(p.id, { researchStatus: "Disqualified", notes: `${p.notes}\nDisqualified ${todayIso()} by ${ctx.actor}${b.reason ? `: ${b.reason}` : ""}` });
        else await ctx.ws.set(p.id, { researchStatus: "Researched" });
        await ctx.store.activity.log(ctx.actor, b.mode === "qualify" ? "qualified" : b.mode === "disqualify" ? "disqualified" : "reset to researched", p.id, b.reason ?? "");
        return { ok: true };
      },
    },
    {
      method: "POST", re: new RegExp(`^/api/prospects/${ID}/reply$`),
      run: async ({ ctx, m, body }) => {
        const b = parse(z.object({ status: z.enum(RESPONSE_STATUSES), note: z.string().max(1000).optional() }), await body());
        await withProspect(ctx, m[1]);
        await recordReply(ctx, m[1].toUpperCase(), b.status, b.note);
        return { ok: true };
      },
    },
    { method: "POST", re: new RegExp(`^/api/prospects/${ID}/seen$`), run: async ({ ctx, m }) => { await logSeen(ctx, (await withProspect(ctx, m[1])).id); return { ok: true }; } },
    { method: "POST", re: new RegExp(`^/api/prospects/${ID}/bounce$`), run: async ({ ctx, m }) => { await logBounce(ctx, (await withProspect(ctx, m[1])).id); return { ok: true }; } },

    {
      method: "GET", re: /^\/api\/drafts$/,
      run: async ({ ctx }) => {
        const drafts = await ctx.store.drafts.all();
        const byId = new Map((await ctx.ws.all()).map((p) => [p.id, p]));
        return drafts.map((d) => {
          const p = byId.get(d.id);
          return { draft: d, prospect: p ? { id: p.id, name: p.name, company: p.company, platform: p.platform, country: p.country, evidence: p.evidence, evurl: p.evurl, profile: p.profile, notes: p.notes, response: p.response, convo: p.convo } : null };
        });
      },
    },
    {
      method: "POST", re: new RegExp(`^/api/prospects/${ID}/draft$`),
      run: async ({ ctx, m, body }) => {
        const p = await withProspect(ctx, m[1]);
        const b = parse(z.object({ kind: z.enum(["first", "followup1", "followup2", "followup3", "warm"]).default("first"), context: z.string().max(1000).optional() }), await body());
        if (b.kind === "first" && !["Qualified", "Researched"].includes(p.researchStatus)) bad("Qualify this prospect first.");
        if (b.kind === "warm" && !["Positive", "Needs More Information", "Call Booked"].includes(p.response)) bad("Warm replies are only for people who have replied.");
        const d = await createDraft(ctx, p, b.kind, b.context);
        await ctx.store.activity.log(ctx.actor, "drafted message", p.id, b.kind);
        return d;
      },
    },
    {
      method: "PUT", re: new RegExp(`^/api/drafts/${ID}$`),
      run: async ({ ctx, m, body }) => {
        const b = parse(z.object({ message: z.string().min(5).max(5000), subject: z.string().max(200).optional() }), await body());
        return editDraft(ctx, m[1].toUpperCase(), b.message, b.subject);
      },
    },
    {
      method: "POST", re: new RegExp(`^/api/drafts/${ID}/approve$`),
      run: async ({ ctx, m, body }) => {
        const b = parse(z.object({ message: z.string().min(5).max(5000).optional() }), (await body()) ?? {});
        try { return await approveDraft(ctx, m[1].toUpperCase(), b.message); } catch (e) { return bad((e as Error).message); }
      },
    },
    { method: "POST", re: new RegExp(`^/api/drafts/${ID}/discard$`), run: async ({ ctx, m }) => { await discardDraft(ctx, m[1].toUpperCase()); return { ok: true }; } },
    {
      method: "POST", re: new RegExp(`^/api/drafts/${ID}/send-email$`),
      run: async ({ ctx, m }) => { try { return await sendEmailDraft(ctx, m[1].toUpperCase()); } catch (e) { return bad((e as Error).message, 422); } },
    },
    {
      method: "POST", re: new RegExp(`^/api/drafts/${ID}/mark-sent$`),
      run: async ({ ctx, m }) => { try { await markDmSent(ctx, m[1].toUpperCase()); return { ok: true }; } catch (e) { return bad((e as Error).message, 422); } },
    },

    { method: "GET", re: /^\/api\/inbox$/, run: async ({ ctx }) => ctx.store.inbox.unhandled() },
    {
      method: "POST", re: /^\/api\/inbox\/([^/]+)\/match$/,
      run: async ({ ctx, m, body }) => {
        const b = parse(z.object({ prospectId: z.string(), status: z.enum(RESPONSE_STATUSES).optional() }), await body());
        const msg = await ctx.store.inbox.get(decodeURIComponent(m[1]));
        if (!msg) bad("Message not found", 404);
        const p = await withProspect(ctx, b.prospectId);
        await ctx.store.senders.map(msg!.senderId, p.id);
        await recordReply(ctx, p.id, b.status ?? "Needs More Information", `Inbound ${msg!.platform}: ${msg!.text.slice(0, 200)}`);
        await ctx.store.inbox.markHandled(msg!.id, p.id);
        return { ok: true };
      },
    },

    { method: "GET", re: /^\/api\/performance$/, run: async ({ ctx, url }) => buildPerformance(ctx, url.searchParams.get("ai") === "1") },

    {
      method: "GET", re: /^\/api\/settings$/,
      run: async ({ ctx, user }) => ({ defs: SETTING_DEFS, defaultTargets: DEFAULT_TARGETS, values: await ctx.store.settings.all(), isAdmin: user.role === "admin", suppression: await ctx.store.suppression.list(), paused: await ctx.store.pause.get(), members: user.role === "admin" ? await ctx.store.members.list() : [] }),
    },
    {
      method: "PUT", re: /^\/api\/settings$/, admin: true,
      run: async ({ ctx, body }) => {
        const b = parse(z.record(z.string().max(8000)), await body());
        const allowed = new Set(SETTING_DEFS.map((d) => d.key));
        for (const [k, v] of Object.entries(b)) {
          if (!allowed.has(k)) bad(`Unknown setting "${k}"`);
          if (k === "targets" && v.trim()) { try { JSON.parse(v); } catch { bad("Lead targets must be valid JSON"); } }
          await ctx.store.settings.set(k, v);
        }
        await ctx.store.activity.log(ctx.actor, "changed settings", undefined, Object.keys(b).join(", "));
        return { ok: true };
      },
    },
    { method: "POST", re: /^\/api\/settings\/resume-email$/, admin: true, run: async ({ ctx }) => { await ctx.store.pause.clear(); await ctx.store.activity.log(ctx.actor, "resumed email sending"); return { ok: true }; } },
    {
      method: "POST", re: /^\/api\/suppression$/,
      run: async ({ ctx, body }) => { const b = parse(z.object({ email: z.string().email() }), await body()); await ctx.store.suppression.add(b.email); await ctx.store.activity.log(ctx.actor, "added opt-out", undefined, b.email); return { ok: true }; },
    },
    {
      method: "POST", re: /^\/api\/members$/, admin: true,
      run: async ({ ctx, body }) => { const b = parse(z.object({ email: z.string().email(), role: z.enum(["admin", "member"]).default("member") }), await body()); await ctx.store.members.add(b.email, b.role); await ctx.store.activity.log(ctx.actor, "added team member", undefined, b.email); return { ok: true }; },
    },
    {
      method: "DELETE", re: /^\/api\/members\/(.+)$/, admin: true,
      run: async ({ ctx, m, user }) => { const email = decodeURIComponent(m[1]); if (email.toLowerCase() === user.email.toLowerCase()) bad("You cannot remove yourself"); await ctx.store.members.remove(email); return { ok: true }; },
    },

    {
      method: "POST", re: /^\/api\/jobs$/,
      run: async ({ ctx, body }) => {
        const b = parse(z.object({ task: z.enum(TASKS), params: z.record(z.unknown()).default({}) }), await body());
        return { jobId: await startJob(ctx, b.task, b.params) };
      },
    },
    { method: "GET", re: /^\/api\/jobs$/, run: async ({ ctx }) => ctx.store.jobs.recent(15) },
    { method: "GET", re: /^\/api\/jobs\/(\d+)$/, run: async ({ ctx, m }) => (await ctx.store.jobs.get(Number(m[1]))) ?? bad("Job not found", 404) },

    {
      method: "GET", re: /^\/api\/export\.xlsx$/,
      run: async ({ ctx }) => {
        const buf = await exportWorkbook(await ctx.ws.all());
        return new Response(new Uint8Array(buf), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="zeecomedia-prospects-${todayIso()}.xlsx"`, "cache-control": "no-store" } });
      },
    },
  ];
}

const ROUTES = routes();

/** Handles every /api request. `db` can be injected for tests. */
/** Turns a server failure into a short, secret-free hint so a broken setup is obvious from the browser instead of a bare 500. */
export function explain(e: unknown): string {
  const err = e as { message?: string; code?: string; errno?: string } | undefined;
  const msg = String(err?.message ?? e ?? "");
  const code = String(err?.code ?? err?.errno ?? "");
  if (/SUPABASE_DB_URL is not set/i.test(msg)) return "Server setup problem: SUPABASE_DB_URL is not set in Netlify. Add the Transaction pooler connection string (port 6543), or SUPABASE_DB_HOST and SUPABASE_DB_PASSWORD, and redeploy.";
  if (/not a valid connection string/i.test(msg)) return "Server setup problem: SUPABASE_DB_URL is not a valid connection string. Use postgresql://postgres.PROJECTREF:PASSWORD@aws-0-REGION.pooler.supabase.com:6543/postgres";
  if (code === "42P01" || /relation ".+" does not exist/i.test(msg)) return "Database setup problem: the tables do not exist yet. Run supabase/schema.sql in the Supabase SQL Editor, then add yourself to the members table.";
  if (code === "28P01" || /password authentication failed/i.test(msg)) return "Database setup problem: the password in SUPABASE_DB_URL is wrong. Reset it in Supabase > Project settings > Database and update Netlify.";
  if (/tenant or user not found/i.test(msg)) return "Database setup problem: the user in SUPABASE_DB_URL must be postgres.YOUR-PROJECT-REF (copy the Transaction pooler string from Supabase > Connect).";
  if (["ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "EAI_AGAIN", "CONNECT_TIMEOUT", "ENETUNREACH"].includes(code) || /CONNECT_TIMEOUT|ENETUNREACH|ENOTFOUND/i.test(msg)) return "Database setup problem: Netlify cannot reach the database. Use the Transaction pooler string (port 6543), not the direct db.*.supabase.co host.";
  return "Something went wrong on the server. Check the function logs in Netlify.";
}

export async function handleApi(req: Request, injected?: Db, authFn: (req: Request, db: Db) => Promise<Member | null> = authenticate): Promise<Response> {
  const url = new URL(req.url);
  try {
    if (req.method === "GET" && url.pathname === "/api/public-config") return json({ supabaseUrl: cfg.supabaseUrl, supabaseAnonKey: cfg.supabaseAnonKey });
    const db = injected ?? getDb();
    const user = await authFn(req, db);
    if (!user) return json({ error: "Please sign in." }, 401);
    const route = ROUTES.map((r) => ({ r, m: r.method === req.method ? url.pathname.match(r.re) : null })).find((x) => x.m);
    if (!route?.m) return json({ error: "Not found" }, 404);
    if (route.r.admin && user.role !== "admin") return json({ error: "Only admins can do this." }, 403);
    const ctx = await createCtx(user.email, db);
    let cached: unknown; let read = false;
    const body = async () => { if (!read) { read = true; cached = await req.json().catch(() => undefined); } return cached; };
    const out = await route.r.run({ ctx, m: route.m, req, url, user, body });
    return out instanceof Response ? out : json(out);
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message }, e.status);
    console.error("api error", e);
    return json({ error: explain(e) }, 500);
  }
}

export const newSecret = (): string => crypto.randomBytes(24).toString("hex");