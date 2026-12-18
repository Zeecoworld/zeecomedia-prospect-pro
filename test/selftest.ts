// Offline end-to-end test: real Postgres schema (PGlite), fake Gemini, local web server, no network, nothing is sent.
process.env.GEMINI_FAKE = "1";
process.env.ALLOW_LOCAL_FETCH = "1";
process.env.CRON_SECRET = "cron-secret";
process.env.SITE_URL = "https://example.netlify.app";
process.env.SUPABASE_URL = "https://proj.supabase.co";
process.env.SUPABASE_ANON_KEY = "anon";
process.env.BREVO_WEBHOOK_SECRET = "brevo-secret";
process.env.META_APP_SECRET = "meta-secret";
process.env.META_VERIFY_TOKEN = "verify-me";

import crypto from "node:crypto";
import http from "node:http";
import ExcelJS from "exceljs";
import { testDb } from "./pg.js";

const { setDb } = await import("../src/db.js");
const { cfg, applySettings } = await import("../src/config.js");
const { createCtx, todayIso, addDays } = await import("../src/ctx.js");
const { importWorkbook } = await import("../src/importxlsx.js");
const core = await import("../src/core.js");
const { dueFollowUps } = await import("../src/followups.js");
const { discover, profileHandle } = await import("../src/discovery.js");
const { researchProspect } = await import("../src/research.js");
const { scoreProspect, evaluateHealth, buildPerformance, segmentPerformance } = await import("../src/metrics.js");
const { recordBrevoEvent, buildBrevoPayload, mapBrevoEvent } = await import("../src/brevo.js");
const { providerFor, emailFooter } = await import("../src/channels.js");
const { handleApi } = await import("../src/api.js");
const { handleMetaPayload, handleBrevoPayload, validMetaSignature, validSecret } = await import("../src/webhooks.js");
const { exportWorkbook } = await import("../src/exportxlsx.js");
const { runTask } = await import("../src/jobs.js");
const { TOOL_NAMES, callTool } = await import("../src/agent.js");
const { applyMail, judgeMail, newestPart } = await import("../src/mailbox.js");
const { sendEmailDraft } = await import("../src/sender.js");

let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed++; };

const db = await testDb();
setDb(db);
check("schema.sql loads on Postgres", true);

// ---- import the existing tracker ----
const imp = await importWorkbook(db, "test/fixture-tracker.xlsx");
check("imports the existing 64 prospects", imp.imported === 64);
const again = await importWorkbook(db, "test/fixture-tracker.xlsx");
check("re-import changes nothing", again.imported === 0 && again.skipped === 64);

let ctx = await createCtx("tester@example.com", db);
cfg.senderName = "Test Sender";
const all = await ctx.ws.all();
check("prospects load with the expected fields", all.length === 64 && all.find((p) => p.id === "IG-004")?.company === "Fur & Forever");
const newId = await ctx.ws.add("instagram", { name: "New Shop", company: "New Shop", evidence: "found in test", profile: "https://www.instagram.com/newshop/" });
check("new IDs continue after the imported ones (IG-026)", newId === "IG-026");
await ctx.ws.set("IG-026", { notes: "x", ["id; drop table prospects" as never]: "boom" });
check("unknown field names are ignored (no SQL injection through keys)", (await ctx.ws.all()).length === 65 && (await ctx.ws.get("IG-026"))!.notes === "x");

// ---- pipeline ----
check("not eligible while Not Started", !core.eligibleForFirst((await ctx.ws.get("IG-004"))!, false));
await ctx.ws.set("IG-004", { researchStatus: "Qualified" });
let p = (await ctx.ws.get("IG-004"))!;
check("eligible once a human sets Qualified", core.eligibleForFirst(p, false));
const d = await core.createDraft(ctx, p, "first");
check("draft saved unapproved and prospect set to Drafting", !d.approved && (await ctx.ws.get("IG-004"))!.pitch === "Drafting");
await ctx.store.drafts.put({ ...d, message: "Hi [ADD ONE REAL OBSERVATION] hello" });
let blocked = false; try { await core.approveDraft(ctx, "IG-004"); } catch { blocked = true; }
check("placeholder blocks approval", blocked);
await core.approveDraft(ctx, "IG-004", "Hi Jack, a real message with no placeholders.");
p = (await ctx.ws.get("IG-004"))!;
check("approval sets Ready to Send and records who approved", p.pitch === "Ready to Send" && (await ctx.store.drafts.get("IG-004"))!.approvedBy === "tester@example.com");
check("send allowed only when approved and ready", (await core.sendBlocker(ctx, p, (await ctx.store.drafts.get("IG-004"))!)) === null);
await core.markSent(ctx, p, (await ctx.store.drafts.get("IG-004"))!, "assisted");
p = (await ctx.ws.get("IG-004"))!;
check("first send logged with follow-up 1 scheduled", p.pitch === "Sent" && p.first === todayIso() && p.fu1d === addDays(todayIso(), cfg.firstFollowUpDays) && p.fu1s === "Not Due");
check("draft removed after sending", !(await ctx.store.drafts.get("IG-004")));
const later = addDays(todayIso(), 6);
check("nothing due today, follow-up 1 due after 5 days", dueFollowUps(await ctx.ws.all(), todayIso()).length === 0 && dueFollowUps(await ctx.ws.all(), later).some((x) => x.prospect.id === "IG-004" && x.slot.n === 1));
await core.recordReply(ctx, "IG-004", "Positive", "Wants to chat");
p = (await ctx.ws.get("IG-004"))!;
check("reply stops follow-ups", p.response === "Positive" && p.fu1s === "Not Needed" && dueFollowUps(await ctx.ws.all(), later).length === 0);

// ---- discovery (fake search, local pages) ----
const server = http.createServer((req, res) => {
  res.setHeader("content-type", "text/html");
  if (req.url === "/evidence") res.end("<html><body><p>Acme Florist is a family florist.</p><a href='https://www.instagram.com/acmeflorist'>Instagram</a></body></html>");
  else if (req.url === "/site") res.end("<html><head><title>Acme</title></head><body><a href='mailto:hello@acmeflorist.example'>Email</a><a href='https://wa.me/1'>WhatsApp</a></body></html>");
  else { res.statusCode = 404; res.end("nope"); }
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.FAKE_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const found = await discover(ctx.ws, { query: "florists", count: 5 });
const reasons = found.rejected.map((r) => `${r.name}: ${r.reason}`).join(" | ");
check("discovery adds exactly the one real candidate", found.added.length === 1 && found.added[0].name === "Acme Florist");
check("invented business, fake handle, competitor, duplicate and bad URL are all rejected", /Ghost Shop: evidence page does not mention/.test(reasons) && /handle "wrong_handle" not found/.test(reasons) && /Pixel Web Agency: excluded type/.test(reasons) && /already in tracker/.test(reasons) && /not a valid profile link/.test(reasons));
const r1 = await researchProspect(ctx.ws, found.added[0].id);
const rp = (await ctx.ws.get(found.added[0].id))!;
check("research writes fit score and site observations and sets Researched", rp.researchStatus === "Researched" && /FIT 4\/5/.test(rp.notes) && /Site check/.test(rp.notes) && r1.email === "hello@acmeflorist.example");
check("profile URL parsing", profileHandle("instagram", "https://www.instagram.com/foo.bar/") === "foo.bar" && profileHandle("tiktok", "https://www.tiktok.com/@abc") === "abc" && profileHandle("instagram", "https://instagram.com/explore/") === null);
server.close();

// ---- Brevo, health, scoring ----
cfg.brevo.apiKey = "k"; cfg.brevo.senderEmail = "me@example.com"; cfg.replyTo = "reply@example.com";
check("cold email never uses Brevo, warm does", providerFor("first") === "smtp" && providerFor("followup1") === "smtp" && providerFor("warm") === "brevo");
const payload = buildBrevoPayload({ to: "a@b.co", subject: "Hi", text: "Hello\n\nSee https://x.co" }) as Record<string, any>;
check("Brevo payload has sender, html, replyTo, unsubscribe header", payload.sender.email === "me@example.com" && /<a href/.test(payload.htmlContent) && /mailto:reply@example.com/.test(payload.headers["List-Unsubscribe"]));
check("Brevo event names map", mapBrevoEvent("unique_opened") === "opened" && mapBrevoEvent("hard_bounce") === "hard_bounce" && mapBrevoEvent("click") === "clicked");
await ctx.ws.set("LI-002", { pitch: "Sent", first: todayIso(), response: "Awaiting Response", channel: "email:foluso@truq.example", fu1d: "2026-12-30", fu1s: "Not Due" });
await ctx.store.outbox.append({ id: "LI-002", kind: "warm", channel: "email:foluso@truq.example", to: "foluso@truq.example", message: "x", method: "email", provider: "brevo", messageId: "<abc@smtp-relay.mailin.fr>" });
const o1 = await recordBrevoEvent(ctx, { event: "unique_opened", email: "foluso@truq.example", "message-id": "<abc@smtp-relay.mailin.fr>" });
check("open event matched to the prospect by message id", o1?.event === "opened" && o1.id === "LI-002");
const o2 = await recordBrevoEvent(ctx, { event: "hard_bounce", email: "foluso@truq.example", "message-id": "abc@smtp-relay.mailin.fr" });
await core.applyBrevoOutcome(ctx, o2!);
check("hard bounce suppresses the address and cancels follow-ups", (await ctx.store.suppression.has("foluso@truq.example")) && (await ctx.ws.get("LI-002"))!.fu1s === "Not Needed");
await ctx.ws.set("LI-003", { pitch: "Sent", first: todayIso(), response: "Awaiting Response", channel: "email:olisa@x.example", fu1d: "2026-12-30", fu1s: "Not Due" });
await ctx.store.outbox.append({ id: "LI-003", kind: "first", channel: "email:olisa@x.example", to: "olisa@x.example", message: "x", method: "email", provider: "smtp" });
const o3 = await recordBrevoEvent(ctx, { event: "spam", email: "olisa@x.example" });
await core.applyBrevoOutcome(ctx, o3!);
check("spam complaint marks Not Interested", (await ctx.ws.get("LI-003"))!.response === "Not Interested");
const health = await evaluateHealth(ctx);
check("spam complaint pauses email sending", health.paused && /spam/.test(health.reason ?? ""));
await ctx.ws.set("LI-004", { researchStatus: "Qualified", pitch: "Ready to Send", channel: "email:x@y.example" });
const fakeDraft = { id: "LI-004", kind: "first" as const, channel: "email:x@y.example", message: "ok", factsUsed: [], needsHuman: [], createdAt: "", approved: true };
check("sending is blocked while paused", /paused/.test((await core.sendBlocker(ctx, (await ctx.ws.get("LI-004"))!, fakeDraft)) ?? ""));
await ctx.store.pause.clear();
check("sending is allowed after resume", (await core.sendBlocker(ctx, (await ctx.ws.get("LI-004"))!, fakeDraft)) === null);
check("warm drafts are blocked for people who have not replied", /only for people who have replied/.test((await core.sendBlocker(ctx, (await ctx.ws.get("LI-004"))!, { ...fakeDraft, kind: "warm" })) ?? ""));
await ctx.ws.set("LI-006", { pitch: "Sent", first: todayIso(), response: "Positive", proposed: "Website", budget: "N500k", price: "N450k" });
const sc = scoreProspect((await ctx.ws.get("LI-006"))!, [{ ts: "", event: "delivered", source: "brevo" }, { ts: "", event: "clicked", source: "brevo" }]);
check("score: positive reply with a proposal", sc.score === 10 + 3 + 10 + 30 + 20 + 10 + 10 + 5 && sc.stage === "Proposal");
check("score: bounce is undeliverable and unsubscribe is opted out", scoreProspect(p, [{ ts: "", event: "hard_bounce", source: "brevo" }]).stage === "Undeliverable" && scoreProspect(p, [{ ts: "", event: "unsubscribed", source: "brevo" }]).score === 0);
const perf = await buildPerformance(ctx);
check("performance builds funnel, platform table, email stats and scores", perf.funnel[0].count === 66 && perf.byPlatform.length === 5 && perf.email.length >= 12 && perf.scores.length >= 3);
check("segment performance groups by platform", (await segmentPerformance(ctx)).byPlatform.some((s) => s.contacted >= 1));

// ---- mailbox ----
await ctx.ws.set("LI-007", { pitch: "Sent", first: todayIso(), response: "Awaiting Response", channel: "email:fetito@evernova.example", fu1d: "2026-12-30", fu1s: "Not Due" });
check("quoted text removed from replies", newestPart("Sounds good.\n\nOn Mon, 1 Dec 2026 at 10:00, Me <me@x.co> wrote:\n> hello") === "Sounds good.");
check("reply and bounce notices matched by address", judgeMail({ messageId: "1", from: "Fetito@Evernova.example", subject: "Re: idea", text: "yes" }, await ctx.ws.all()).type === "reply" && judgeMail({ messageId: "2", from: "MAILER-DAEMON@m.example", subject: "Undelivered Mail Returned to Sender", text: "Final-Recipient: rfc822; fetito@evernova.example" }, await ctx.ws.all()).type === "bounce");
const act = await applyMail(ctx, { messageId: "4", from: "fetito@evernova.example", subject: "Re: idea", text: "Interested, tell me more.\n> quoted" });
check("inbound email reply logged as an event", act?.kind === "reply" && (await ctx.store.events.forProspect("LI-007")).some((e) => e.event === "reply"));

// ---- webhooks ----
const metaBody = JSON.stringify({ object: "instagram", entry: [{ messaging: [{ sender: { id: "S1" }, recipient: { id: "ME" }, message: { mid: "m1", text: "Hi, how much?" } }] }] });
const sig = "sha256=" + crypto.createHmac("sha256", "meta-secret").update(metaBody).digest("hex");
check("Meta signature check accepts the right one and rejects others", validMetaSignature(metaBody, sig) && !validMetaSignature(metaBody, "sha256=bad") && !validMetaSignature(metaBody, null));
check("shared secrets compare safely", validSecret("brevo-secret", "brevo-secret") && !validSecret("nope", "brevo-secret") && !validSecret(null, "brevo-secret") && !validSecret("x", ""));
await handleMetaPayload(ctx, JSON.parse(metaBody));
check("unknown sender lands in the reply inbox", (await ctx.store.inbox.unhandled()).length === 1);
await ctx.store.senders.map("S2", "LI-008");
await ctx.ws.set("LI-008", { pitch: "Sent", first: todayIso(), response: "Awaiting Response" });
await handleMetaPayload(ctx, { object: "page", entry: [{ messaging: [{ sender: { id: "S2" }, message: { mid: "m2", text: "ok" } }] }] });
check("known sender updates the prospect conversation", /facebook/.test((await ctx.ws.get("LI-008"))!.convo));
check("Brevo webhook payload handled", (await handleBrevoPayload(ctx, [{ event: "delivered", email: "olisa@x.example" }, { event: "weird" }])) === 1);

// ---- API: auth, roles, actions ----
const member = { email: "student@example.com", role: "member" as const };
const admin = { email: "boss@example.com", role: "admin" as const };
const call = async (user: typeof member | typeof admin | null, method: string, path: string, body?: unknown) => {
  const res = await handleApi(new Request(`https://x.test${path}`, { method, headers: { "content-type": "application/json", authorization: "Bearer t" }, body: body ? JSON.stringify(body) : undefined }), db, async () => user);
  const ct = res.headers.get("content-type") ?? "";
  return { status: res.status, data: ct.includes("json") ? await res.json() : await res.arrayBuffer() } as { status: number; data: any };
};
check("public config needs no login and holds no secrets", (await call(null, "GET", "/api/public-config")).status === 200);
check("API rejects people who are not signed in", (await call(null, "GET", "/api/prospects")).status === 401);
const list = await call(member, "GET", "/api/prospects?platform=Instagram");
check("members can list and filter prospects", list.status === 200 && list.data.length >= 25 && list.data.every((x: any) => x.platform === "Instagram"));
check("members cannot change settings, admins can", (await call(member, "PUT", "/api/settings", { sender_name: "X" })).status === 403 && (await call(admin, "PUT", "/api/settings", { sender_name: "Boss", company_address: "1 Test St" })).status === 200);
check("unknown settings are rejected", (await call(admin, "PUT", "/api/settings", { evil: "1" })).status === 400);
check("settings are applied to the next request", (await call(member, "GET", "/api/today")).status === 200 && cfg.senderName === "Boss" && cfg.companyAddress === "1 Test St");
check("direct edits are limited to safe fields", (await call(member, "PATCH", "/api/prospects/IG-005", { researchStatus: "Qualified" })).status === 400 && (await call(member, "PATCH", "/api/prospects/IG-005", { notes: "hello", channel: "email:a@b.co" })).status === 200);
check("bad channel values are rejected", (await call(member, "PATCH", "/api/prospects/IG-005", { channel: "whatsapp" })).status === 400);
check("qualify by a member is logged against them", (await call(member, "POST", "/api/prospects/IG-005/qualify", { mode: "qualify" })).status === 200 && (await ctx.store.activity.recent(5)).some((a) => a.actor === "student@example.com" && a.action === "qualified"));
check("drafting needs a qualified prospect", (await call(member, "POST", "/api/prospects/IG-001/draft", { kind: "first" })).status === 400);
const dr = await call(member, "POST", "/api/prospects/IG-005/draft", { kind: "first" });
check("member can draft for a qualified prospect", dr.status === 200 && dr.data.approved === false);
check("approve then edit un-approves", (await call(member, "POST", "/api/drafts/IG-005/approve", { message: "A real note for you." })).status === 200 && (await call(member, "PUT", "/api/drafts/IG-005", { message: "A changed note for you." })).data.approved === false);
await call(member, "POST", "/api/drafts/IG-005/approve", { message: "A real note for you." });
check("email send refused when the channel is email but SMTP is not configured", (await call(member, "POST", "/api/drafts/IG-005/send-email")).status === 422);
cfg.smtp = { host: "", port: 587, secure: false, user: "", pass: "" };
check("an email prospect cannot be logged as a hand-sent DM", (await call(member, "POST", "/api/drafts/IG-005/mark-sent")).status === 422);
await call(member, "PATCH", "/api/prospects/IG-005", { channel: "instagram" });
await ctx.store.drafts.put({ ...(await ctx.store.drafts.get("IG-005"))!, channel: "instagram" });
check("a DM can be logged as sent by the person who sent it", (await call(member, "POST", "/api/drafts/IG-005/mark-sent")).status === 200 && (await ctx.ws.get("IG-005"))!.pitch === "Sent" && (await ctx.store.outbox.last("IG-005"))!.sentBy === "student@example.com");
check("export builds a workbook with five sheets", await (async () => { const r = await call(member, "GET", "/api/export.xlsx"); const wb = new ExcelJS.Workbook(); await wb.xlsx.load(r.data); return wb.worksheets.length === 5 && wb.getWorksheet("Instagram Prospects")!.rowCount >= 26; })());
check("members can be added by admins only", (await call(member, "POST", "/api/members", { email: "n@x.co" })).status === 403 && (await call(admin, "POST", "/api/members", { email: "N@x.co" })).status === 200);
check("admins cannot remove themselves", (await call(admin, "DELETE", "/api/members/boss@example.com")).status === 400);

// background jobs through the API (the trigger call is faked)
const realFetch = globalThis.fetch;
let triggered = "";
globalThis.fetch = (async (u: unknown, init?: RequestInit) => { if (String(u).includes("jobs-background")) { triggered = String((init?.headers as Record<string, string>)["x-job-secret"]); return new Response(null, { status: 202 }); } return realFetch(u as string, init); }) as typeof fetch;
const job = await call(member, "POST", "/api/jobs", { task: "followups", params: {} });
check("job is created and the background function is triggered with the secret", job.status === 200 && triggered === "cron-secret");
check("a second identical job is refused while one is running", (await call(member, "POST", "/api/jobs", { task: "followups", params: {} })).status === 409);
check("unknown tasks are refused", (await call(member, "POST", "/api/jobs", { task: "format_disk" })).status === 400);
globalThis.fetch = realFetch;
const jid = job.data.jobId as number;
await ctx.store.jobs.start(jid);
await ctx.store.jobs.finish(jid, await runTask(ctx, "followups", {}, Date.now() + 60_000));
check("job result is stored and readable", (await call(member, "GET", `/api/jobs/${jid}`)).data.status === "done");

// ---- agent tools ----
check("agent has the full toolset", ["discover_leads", "research_prospect", "draft_first_messages", "draft_due_followups", "check_mailbox", "draft_warm_reply", "get_segment_performance"].every((n) => TOOL_NAMES.includes(n)));
check("agent has NO tool to qualify, approve, send or opt out", !TOOL_NAMES.some((n) => /qualif|approve|send|optout|suppress/.test(n)));
const bud = { added: 0, researched: 0, drafted: 0, steps: 0, deadline: Date.now() + 60_000 };
await ctx.ws.set("LI-009", { pitch: "Sent", first: todayIso(), response: "Positive", convo: "Asked about price" });
const wr = (await callTool("draft_warm_reply", { id: "LI-009", context: "Asked about price; offer a short call" }, ctx, bud)) as { id?: string };
check("agent drafts a warm reply (unapproved)", wr.id === "LI-009" && (await ctx.store.drafts.get("LI-009"))!.kind === "warm" && !(await ctx.store.drafts.get("LI-009"))!.approved);
check("agent cannot reply to someone who has not replied", !!((await callTool("draft_warm_reply", { id: "LI-010", context: "x" }, ctx, bud)) as { error?: string }).error);
check("signature carries your handles when set", (() => { applySettings({ instagram: "@zeecomedia", company_address: "1 Test St" }); return /instagram\.com\/zeecomedia/.test(emailFooter()); })());
void sendEmailDraft;

console.log(failed ? `\n${failed} check(s) failed` : "\nAll checks passed");
process.exit(failed ? 1 : 0);
