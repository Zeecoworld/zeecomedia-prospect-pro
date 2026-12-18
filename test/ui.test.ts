// Runs the real dashboard script in jsdom against the real API and a real Postgres engine (PGlite).
process.env.GEMINI_FAKE = "1";
process.env.SUPABASE_URL = "https://proj.supabase.co";
process.env.SUPABASE_ANON_KEY = "anon";
process.env.CRON_SECRET = "s";
process.env.SITE_URL = "https://example.netlify.app";

import fs from "node:fs";
import { JSDOM } from "jsdom";
import { testDb } from "./pg.js";

const { setDb } = await import("../src/db.js");
const { importWorkbook } = await import("../src/importxlsx.js");
const { handleApi } = await import("../src/api.js");
const { cfg } = await import("../src/config.js");

let failed = 0;
const check = (name: string, ok: boolean) => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); if (!ok) failed++; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const db = await testDb();
setDb(db);
await importWorkbook(db, "test/fixture-tracker.xlsx");
cfg.senderName = "Test Sender";
await db.query(`update prospects set research_status='Researched', notes='FIT 5/5. Hook: x. Site check: Published contact email: owner@biz.example.' where id='IG-010'`);
await db.query(`update prospects set research_status='Researched', notes='FIT 2/5. weak' where id='IG-011'`);
await db.query(`update prospects set research_status='Qualified', channel='instagram' where id='IG-012'`);
await db.query(`update prospects set name='<img src=x onerror=window.__pwned=1>', company='<b>Bold Co</b>' where id='IG-013'`);

const user = { email: "student@example.com", role: "admin" as const };
const html = fs.readFileSync("public/index.html", "utf8").replace(/<script[\s\S]*?<\/script>/g, "");
const dom = new JSDOM(html, { url: "https://desk.test/", pretendToBeVisual: true, runScripts: "outside-only" });
const w = dom.window as unknown as Window & Record<string, any>;
w.fetch = (async (input: string, init?: RequestInit) => {
  const req = new Request(new URL(String(input), "https://desk.test").toString(), init);
  return handleApi(req, db, async () => user);
}) as typeof fetch;
w.HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
w.HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new w.Event("close")); };

let code = fs.readFileSync("public/app.js", "utf8");
code = code.replace(/import \{ createClient \} from "[^"]+";/, `const createClient = () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }), signOut: async () => {}, signInWithPassword: async () => ({ error: null }), signInWithOtp: async () => ({ error: null }) } });`);
const errors: string[] = [];
w.addEventListener("error", (e: any) => errors.push(String(e.message)));
w.eval(code);

const waitFor = async (fn: () => boolean, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return true; await sleep(50); } return false; };
const doc = w.document;
const text = () => doc.getElementById("page")?.textContent ?? "";
const go = async (hash: string, probe: () => boolean) => { w.location.hash = hash; return waitFor(probe); };
const click = (label: string) => { const b = [...doc.querySelectorAll("button, a.btn")].find((x) => x.textContent?.trim() === label) as HTMLElement | undefined; b?.click(); return !!b; };

check("dashboard boots and shows the nav rail", await waitFor(() => !!doc.querySelector(".rail")) && doc.querySelectorAll("a.nav").length === 9);
check("Today page greets and lists what needs you", await waitFor(() => /Good (morning|afternoon|evening)/.test(text())) && /researched prospects are waiting/.test(text()));
check("Today page has no stray null text", !/null|\[object/.test(text()));
check("funnel strip is drawn", doc.querySelectorAll(".funnel .stage").length === 8);
check("nav badges show counts", [...doc.querySelectorAll("[data-count]")].some((e) => !(e as HTMLElement).hidden && e.textContent === "2"));

check("Qualify page lists the best fit first", await go("#/qualify", () => doc.querySelectorAll(".queue .item").length === 2) && doc.querySelector(".queue .item")!.textContent!.includes("fit 5/5"));
check("Qualify detail offers the published email", /Qualify and email owner@biz.example/.test(doc.querySelector(".queue .detail")!.textContent!));
click("Qualify and email owner@biz.example");
await sleep(600);
const q = (await db.query<{ research_status: string; channel: string }>(`select research_status, channel from prospects where id='IG-010'`))[0];
check("clicking qualify updates the prospect and sets the email channel", q.research_status === "Qualified" && q.channel === "email:owner@biz.example");

check("Review page is empty until a draft exists", await go("#/review", () => /No drafts need review/.test(text())));
const d = await handleApi(new Request("https://desk.test/api/prospects/IG-012/draft", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "first" }) }), db, async () => user);
check("a draft can be created through the API", d.status === 200);
await go("#/qualify", () => true); await go("#/review", () => doc.querySelectorAll(".queue .item").length === 1);
const ta = doc.querySelector(".queue textarea") as HTMLTextAreaElement;
check("Review shows the draft in an editable box", !!ta && ta.value.length > 10);
ta.value = "Hi [ADD ONE REAL OBSERVATION] test"; ta.dispatchEvent(new w.Event("input"));
check("placeholder warning appears", !(doc.querySelector(".banner.warn[hidden]") === null && false) && /placeholder/.test(doc.querySelector(".queue .detail")!.textContent!));
ta.value = "Hi, a real, edited message."; ta.dispatchEvent(new w.Event("input"));
click("Approve message");
await sleep(700);
const dr = (await db.query<{ approved: boolean; approved_by: string; message: string }>(`select approved, approved_by, message from drafts where prospect_id='IG-012'`))[0];
check("approving saves the edit and records who approved", dr.approved && dr.approved_by === "student@example.com" && dr.message === "Hi, a real, edited message.");

check("Send page shows the approved DM with copy, open and sent buttons", await go("#/send", () => doc.querySelectorAll(".queue .item").length === 1) && !!doc.querySelector(".msg") && [...doc.querySelectorAll("button")].some((b) => b.textContent === "I sent it"));
click("I sent it");
await sleep(700);
const sent = (await db.query<{ pitch_status: string; fu1_status: string }>(`select pitch_status, fu1_status from prospects where id='IG-012'`))[0];
check("marking sent schedules the follow-up", sent.pitch_status === "Sent" && sent.fu1_status === "Not Due");

check("Prospects page lists prospects and filters", await go("#/prospects", () => doc.querySelectorAll("tbody tr").length > 20));
const search = doc.querySelector(".filters input") as HTMLInputElement;
search.value = "Fur"; search.dispatchEvent(new w.Event("input"));
check("search narrows the table", doc.querySelectorAll("tbody tr").length >= 1 && doc.querySelectorAll("tbody tr").length < 5);
search.value = "Bold Co"; search.dispatchEvent(new w.Event("input"));
check("scraped text with HTML is shown as plain text and never runs", doc.querySelectorAll("tbody tr").length === 1 && doc.querySelector("tbody tr")!.textContent!.includes("<b>Bold Co</b>") && !doc.querySelector("tbody img") && !w.__pwned);
(doc.querySelector("tbody tr") as HTMLElement).click();
await sleep(500);
check("clicking a row opens the prospect dialog", !!doc.querySelector("dialog[open]") && /Save changes/.test(doc.querySelector("dialog")!.textContent!));

check("Performance page renders funnel, platforms, email and scores", await go("#/performance", () => /Conversation scores/.test(text())) && doc.querySelectorAll("table").length >= 4 && /Sent|Contacted/.test(text()));
check("Replies page renders", await go("#/replies", () => /Waiting for your answer/.test(text())));
check("Find leads page renders the search form", await go("#/discover", () => /Search and verify/.test(text())));
const settingsOk = await go("#/settings", () => /Your accounts/.test(text()));
check("Settings page renders groups and the team list for admins", settingsOk && /Team/.test(text()) && /Download prospects as Excel/.test(text()));
const nameInput = [...doc.querySelectorAll(".fields input")][0] as HTMLInputElement;
nameInput.value = "Dashboard Tester";
click("Save settings");
await sleep(700);
check("saving settings stores them", (await db.query<{ value: string }>(`select value from settings where key='sender_name'`))[0]?.value === "Dashboard Tester");
check("no stray \"null\" or object text on any page", !/null|\[object/.test(text()) && !/\[object/.test(doc.body.textContent ?? ""));
check("no script errors occurred in the page", errors.length === 0);

console.log(failed ? `\n${failed} check(s) failed` : "\nAll UI checks passed");
process.exit(failed ? 1 : 0);
