import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm";

/* ---------- small helpers (all text is inserted as text, never as HTML) ---------- */
const $app = document.getElementById("app");
const $toast = document.getElementById("toast");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "");

function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k === "class") e.className = v;
    else if (k === "value") value = v;
    else if (k === "checked") e.checked = !!v;
    else if (k === "disabled") e.disabled = !!v;
    else if (k.startsWith("on") && typeof v === "function") e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  if (value !== undefined) e.value = value;
  return e;
}

function toast(msg, isError = false) {
  const t = h("div", { class: isError ? "err" : "" }, msg);
  $toast.append(t);
  setTimeout(() => t.remove(), isError ? 7000 : 3500);
}

/** Replaces an element's children, flattening arrays and skipping empty slots. */
const mount = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));
const pill = (text, tone = "") => h("span", { class: `pill ${tone}` }, text || "none");
const TONE = { Positive: "good", "Call Booked": "good", Qualified: "good", Won: "good", Sent: "info", Replied: "good", "Needs More Information": "info", "Not Interested": "bad", Disqualified: "bad", "No Response": "warn", Researched: "info", Drafting: "warn", "Ready to Send": "info" };
const statusPill = (s) => pill(s, TONE[s] || "");
const fit = (notes) => Number((notes || "").match(/FIT (\d)\/5/)?.[1] || 0);
const publishedEmail = (notes) => (notes || "").match(/Published contact email: ([^\s,;]+@[^\s,;]+?)\.?(?:\s|$)/)?.[1] || "";

/* ---------- api + auth ---------- */
let supa = null;
let me = null;

async function token() {
  const { data } = await supa.auth.getSession();
  return data.session?.access_token || "";
}

async function api(path, opts = {}) {
  const headers = { "content-type": "application/json", authorization: `Bearer ${await token()}` };
  const res = await fetch(path, { method: opts.method || "GET", headers, body: opts.body ? JSON.stringify(opts.body) : undefined });
  if (res.status === 401) { await showLogin("Your session ended. Sign in again."); throw new Error("signed out"); }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try { msg = (await res.json()).error || msg; } catch { /* keep default */ }
    throw new Error(msg);
  }
  return opts.raw ? res : res.json();
}

async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); return r; }
  catch (e) { if (e.message !== "signed out") toast(e.message, true); return undefined; }
}

/** Errors that usually clear up if we wait and try again (Gemini quota / overload). */
const retryable = (msg) => /quota|RESOURCE_EXHAUSTED|rate.?limit|overloaded|UNAVAILABLE|\b(429|500|502|503|504)\b/i.test(msg || "");

async function runJob(task, params, label, attempt = 0) {
  const MAX_AUTO_RETRIES = 3, WAIT_SECONDS = 60;
  const { jobId } = await api("/api/jobs", { method: "POST", body: { task, params } });
  const bar = document.getElementById("busy");
  if (bar) { bar.hidden = false; bar.textContent = `${label} is running. You can keep working; this page updates when it finishes.`; }
  for (let i = 0; i < 300; i++) {
    await sleep(3000);
    const j = await api(`/api/jobs/${jobId}`);
    if (j.status === "done") { if (bar) bar.hidden = true; toast(`${label} finished.`); return j.result; }
    if (j.status === "failed") {
      if (retryable(j.error) && attempt < MAX_AUTO_RETRIES) {
        // Show the message, then count down and start the job again by itself.
        toast(j.error, true);
        for (let s = WAIT_SECONDS; s > 0; s--) {
          if (bar) { bar.hidden = false; bar.textContent = `Google is limiting requests. Trying ${label} again in ${s}s (retry ${attempt + 1} of ${MAX_AUTO_RETRIES}).`; }
          await sleep(1000);
        }
        return runJob(task, params, label, attempt + 1);
      }
      if (bar) bar.hidden = true;
      throw new Error(j.error || `${label} failed`);
    }
  }
  throw new Error(`${label} is taking longer than expected. Check the Today page later.`);
}

async function showLogin(message = "") {
  me = null;
  const email = h("input", { type: "email", id: "email", autocomplete: "username", required: true });
  const pass = h("input", { type: "password", id: "pass", autocomplete: "current-password" });
  const note = h("p", { class: "hint", role: "alert" }, message);
  const form = h("form", { class: "panel stack", onsubmit: async (ev) => {
    ev.preventDefault();
    const { error } = await supa.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
    if (error) note.textContent = error.message; else boot();
  } },
    h("div", {}, h("label", { for: "email" }, "Email"), email),
    h("div", {}, h("label", { for: "pass" }, "Password"), pass),
    h("div", { class: "row" },
      h("button", { class: "primary", type: "submit" }, "Sign in"),
      h("button", { type: "button", class: "quiet", onclick: async () => {
        if (!email.value.trim()) { note.textContent = "Enter your email first."; return; }
        const { error } = await supa.auth.signInWithOtp({ email: email.value.trim(), options: { shouldCreateUser: false, emailRedirectTo: location.origin } });
        note.textContent = error ? error.message : "Check your email for a sign-in link.";
      } }, "Email me a sign-in link")),
    note);
  $app.replaceChildren(h("div", { class: "login" }, h("h1", {}, "Zeecomedia outreach desk"), h("p", { class: "hint" }, "Team members only."), form));
}

/* ---------- shell and routing ---------- */
const NAV = [
  ["today", "Today"], ["qualify", "Qualify"], ["review", "Review"], ["send", "Send"], ["replies", "Replies"],
  ["prospects", "Prospects"], ["discover", "Find leads"], ["performance", "Performance"], ["settings", "Settings"],
];
let counts = {};

function shell() {
  const main = h("main", { id: "main", tabindex: "-1" }, h("div", { id: "busy", class: "busy", role: "status", hidden: true }), h("div", { id: "page" }));
  const nav = h("nav", { "aria-label": "Main" }, NAV.map(([id, label]) => h("a", { class: "nav", href: `#/${id}`, "data-id": id }, h("span", {}, label), h("span", { class: "count", "data-count": id, hidden: true }))));
  const rail = h("aside", { class: "rail" }, h("div", { class: "brand" }, "Outreach desk"), nav,
    h("div", { class: "who" }, me.email, h("br"), me.role === "admin" ? "Admin" : "Team member", h("br"),
      h("button", { onclick: async () => { await supa.auth.signOut(); showLogin(); } }, "Sign out")));
  $app.replaceChildren(h("div", { class: "shell" }, rail, main));
}

function setBadges() {
  const map = { qualify: counts.toQualify, review: counts.toReview, send: (counts.emailToSend || 0) + (counts.dmToSend || 0), replies: (counts.unmatchedReplies || 0) + (counts.needsReply || 0) };
  document.querySelectorAll("[data-count]").forEach((el) => { const n = map[el.dataset.count] || 0; el.hidden = !n; el.textContent = n; });
}

async function refreshCounts() {
  try { counts = (await api("/api/today")).counts; setBadges(); } catch { /* badges are optional */ }
}

const PAGES = {};
async function route() {
  if (!me) return;
  const id = (location.hash.replace(/^#\//, "") || "today").split("?")[0];
  const page = PAGES[id] || PAGES.today;
  document.querySelectorAll("a.nav").forEach((a) => a.setAttribute("aria-current", a.dataset.id === (PAGES[id] ? id : "today") ? "page" : "false"));
  const target = document.getElementById("page");
  target.replaceChildren(h("p", { class: "hint" }, "Loading…"));
  try { await page(target); } catch (e) { if (e.message !== "signed out") target.replaceChildren(h("div", { class: "banner bad" }, `This page could not load: ${e.message}`)); }
  refreshCounts();
}
const reload = () => route();
const head = (title, sub, ...right) => h("div", { class: "page-head" }, h("div", {}, h("h1", {}, title), sub ? h("p", {}, sub) : null), h("div", { class: "row" }, right));

/* ---------- generic two-pane queue ---------- */
function queue({ items, key, title, subtitle, detail, emptyText }) {
  const wrap = h("div", { class: "queue" });
  let selected = items[0] ? key(items[0]) : null;
  const draw = () => {
    const current = items.find((i) => key(i) === selected);
    wrap.classList.toggle("detail-open", !!current && wrap.dataset.open === "1");
    const list = h("div", { class: "list", role: "list" }, items.length ? items.map((it) => h("button", {
      class: "item", role: "listitem", "aria-current": key(it) === selected ? "true" : "false",
      onclick: () => { selected = key(it); wrap.dataset.open = "1"; draw(); },
    }, h("span", { class: "t" }, title(it)), h("span", { class: "s" }, subtitle(it)))) : h("div", { class: "empty" }, emptyText));
    const pane = h("div", { class: "detail" }, current ? [h("button", { class: "back quiet", onclick: () => { wrap.dataset.open = "0"; draw(); } }, "Back to list"), detail(current)] : h("div", { class: "empty" }, emptyText));
    wrap.replaceChildren(list, pane);
    wrap.classList.toggle("detail-open", !!current && wrap.dataset.open === "1");
  };
  draw();
  return wrap;
}

/* ---------- Today ---------- */
PAGES.today = async (el) => {
  const d = await api("/api/today");
  counts = d.counts; setBadges();
  const c = d.counts;
  const lines = [];
  const line = (n, text, to) => { if (n > 0) lines.push(h("li", {}, h("a", { href: `#/${to}` }, `${n} ${text}`))); };
  line(c.toQualify, c.toQualify === 1 ? "researched prospect is waiting for your yes or no" : "researched prospects are waiting for your yes or no", "qualify");
  line(c.toReview, c.toReview === 1 ? "drafted message needs your review" : "drafted messages need your review", "review");
  line(c.emailToSend, c.emailToSend === 1 ? "approved email is ready to send" : "approved emails are ready to send", "send");
  line(c.dmToSend, c.dmToSend === 1 ? "approved message is ready for you to send by hand" : "approved messages are ready for you to send by hand", "send");
  line(c.needsReply, c.needsReply === 1 ? "person replied and needs an answer" : "people replied and need an answer", "replies");
  line(c.unmatchedReplies, c.unmatchedReplies === 1 ? "incoming message is not matched to a prospect" : "incoming messages are not matched to a prospect", "replies");
  line(c.followupsDue, c.followupsDue === 1 ? "follow-up is due and ready to draft" : "follow-ups are due and ready to draft", "discover");
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const max = Math.max(1, ...d.funnel.map((f) => f.count));
  const stages = ["Prospects found", "Researched or qualified", "Qualified by you", "First messages sent", "Replies received", "Positive or engaged", "Calls booked", "Won"];
  const strip = h("div", { class: "funnel", role: "list", "aria-label": "Pipeline funnel" }, stages.map((s) => {
    const f = d.funnel.find((x) => x.label === s) || { count: 0 };
    const bar = h("div", { class: "bar" }); bar.style.height = `${8 + Math.round(48 * (f.count / max))}px`;
    return h("div", { class: "stage", role: "listitem" }, h("div", { class: "num" }, f.count), bar, h("div", { class: "lab" }, s), f.rate ? h("div", { class: "rate" }, `${f.rate} of sent`) : null);
  }));
  const last = d.lastRun ? `Last agent run: ${d.lastRun.day}.` : "The agent has not run yet.";
  mount(el, 
    d.health.paused ? h("div", { class: "banner bad" }, `Email sending is paused: ${d.health.reason}. An admin can resume it in Settings once the cause is fixed.`) : null,
    h("div", { class: "letter" }, h("h1", {}, `${hello}.`),
      lines.length ? [h("p", {}, "Here is what needs you today:"), h("ul", {}, lines)] : h("p", {}, "Nothing is waiting for you. Run the agent to find and research more prospects.")),
    strip,
    h("div", { class: "cols2" },
      h("div", { class: "panel" }, h("h2", {}, "Agent"), h("p", { class: "hint" }, `${last} It finds and checks new leads, researches them, drafts messages and follow-ups. It never sends or approves anything.`),
        h("div", { class: "row" }, h("button", { class: "primary", onclick: () => act(async () => { await runJob("daily", {}, "The daily run"); reload(); }) }, "Run the agent now")),
        d.report ? h("div", {}, h("h3", {}, `Latest report (${d.report.day})`), h("pre", { class: "report" }, d.report.markdown)) : null),
      h("div", { class: "panel" }, h("h2", {}, "Recent activity"),
        d.activity.length ? h("ul", {}, d.activity.map((a) => h("li", {}, `${a.actor.split("@")[0]} ${a.action}${a.prospect_id ? ` (${a.prospect_id})` : ""}`))) : h("p", { class: "hint" }, "Nothing yet."),
        d.jobs.length ? [h("h3", {}, "Recent background jobs"), h("ul", {}, d.jobs.map((j) => h("li", {}, `${j.task}: ${j.status}${j.error ? ` (${j.error})` : ""}`)))] : null)));
};

/* ---------- Qualify ---------- */
PAGES.qualify = async (el) => {
  const rows = (await api("/api/prospects?research=Researched")).sort((a, b) => fit(b.notes) - fit(a.notes));
  const q = queue({
    items: rows, key: (p) => p.id, emptyText: "No researched prospects are waiting. Run the agent or research prospects from the Prospects page.",
    title: (p) => p.company || p.name, subtitle: (p) => `${p.platform} · ${p.country || "country unknown"} · fit ${fit(p.notes) || "?"}/5`,
    detail: (p) => {
      const email = publishedEmail(p.notes);
      const reason = h("input", { placeholder: "Why not? (optional)", "aria-label": "Reason for disqualifying" });
      const done = async (mode, extra) => { const r = await act(() => api(`/api/prospects/${p.id}/qualify`, { method: "POST", body: { mode, ...extra } }), mode === "disqualify" ? "Disqualified." : "Qualified."); if (r) reload(); };
      return h("div", { class: "stack" },
        h("h2", {}, p.company || p.name), prospectFacts(p),
        h("div", {}, h("h3", {}, "Research notes"), h("pre", { class: "report" }, p.notes || "No notes yet.")),
        h("div", { class: "row" },
          h("button", { class: "primary", onclick: () => done("qualify") }, "Qualify"),
          email ? h("button", { onclick: () => done("qualify", { email }) }, `Qualify and email ${email}`) : null,
          h("button", { class: "danger", onclick: () => done("disqualify", { reason: reason.value }) }, "Disqualify"), reason),
        h("p", { class: "hint" }, "Before you qualify: open the profile and the evidence link, and check the business is real, active and a good fit. The research is automated and can be wrong."));
    },
  });
  mount(el, head("Qualify", "You decide who is worth contacting. Only qualified prospects get a drafted message."), q);
};

function prospectFacts(p) {
  const link = (u, t) => (safeUrl(u) ? h("a", { href: safeUrl(u), target: "_blank", rel: "noopener noreferrer" }, t) : "none");
  return h("dl", { class: "kv" },
    h("dt", {}, "Who"), h("dd", {}, `${p.name}${p.role ? `, ${p.role}` : ""}`),
    h("dt", {}, "Where"), h("dd", {}, `${p.platform}, ${p.country || "country unknown"}; ${p.industry || "industry unknown"}`),
    h("dt", {}, "Profile"), h("dd", {}, link(p.profile, p.profile)),
    h("dt", {}, "Website"), h("dd", {}, safeUrl(p.website.split(" ")[0]) ? link(p.website.split(" ")[0], p.website) : p.website || "none"),
    h("dt", {}, "Evidence"), h("dd", {}, p.evidence || "none"),
    h("dt", {}, "Evidence link"), h("dd", {}, link(p.evurl, p.evurl)),
    h("dt", {}, "Possible services"), h("dd", {}, p.service || "none"),
    h("dt", {}, "Opportunity (a guess)"), h("dd", {}, p.opp || "none"));
}

/* ---------- Review ---------- */
PAGES.review = async (el) => {
  const rows = (await api("/api/drafts")).filter((x) => !x.draft.approved);
  const q = queue({
    items: rows, key: (x) => x.draft.id, emptyText: "No drafts need review. Qualified prospects get drafts when you run the agent or press Draft messages on the Find leads page.",
    title: (x) => x.prospect?.company || x.prospect?.name || x.draft.id, subtitle: (x) => `${x.draft.kind} · ${x.draft.channel}`,
    detail: (x) => {
      const d = x.draft;
      const msg = h("textarea", { "aria-label": "Message", value: d.message });
      const subj = d.channel.startsWith("email:") ? h("input", { "aria-label": "Subject", value: d.subject || "" }) : null;
      const warn = h("p", { class: "banner warn", hidden: true }, "This message still has a [placeholder]. Replace it with a real detail before approving.");
      const check = () => { warn.hidden = !/\[[^\]\n]{2,}\]/.test(msg.value); };
      msg.addEventListener("input", check); check();
      return h("div", { class: "stack" },
        h("h2", {}, x.prospect?.company || x.draft.id), h("p", { class: "hint" }, `${d.kind} message via ${d.channel}`),
        x.prospect ? h("div", {}, h("h3", {}, "Evidence"), h("p", {}, x.prospect.evidence), safeUrl(x.prospect.evurl) ? h("a", { href: safeUrl(x.prospect.evurl), target: "_blank", rel: "noopener noreferrer" }, "Read the evidence") : null) : null,
        d.needsHuman.length ? h("div", { class: "banner warn" }, `Check before approving: ${d.needsHuman.join("; ")}`) : null,
        d.factsUsed.length ? h("p", { class: "hint" }, `Facts the message relies on: ${d.factsUsed.join(" | ")}`) : null,
        subj ? h("div", {}, h("label", {}, "Subject"), subj) : null,
        h("div", {}, h("label", {}, "Message"), msg), warn,
        h("div", { class: "row" },
          h("button", { class: "primary", onclick: async () => {
            const r = await act(async () => { await api(`/api/drafts/${d.id}`, { method: "PUT", body: { message: msg.value, subject: subj?.value } }); return api(`/api/drafts/${d.id}/approve`, { method: "POST", body: { message: msg.value } }); }, "Approved. It is now in Send.");
            if (r) reload();
          } }, "Approve message"),
          h("button", { onclick: async () => { const r = await act(() => api(`/api/prospects/${d.id}/draft`, { method: "POST", body: { kind: d.kind, context: d.context } }), "New draft written."); if (r) reload(); } }, "Write a new draft"),
          h("button", { class: "danger", onclick: async () => { const r = await act(() => api(`/api/drafts/${d.id}/discard`, { method: "POST" }), "Draft discarded."); if (r) reload(); } }, "Discard")),
        h("p", { class: "hint" }, "Read every word. You are sending this under your own name."));
    },
  });
  mount(el, head("Review", "Edit and approve each message. Nothing is sent until you approve it."), q);
};

/* ---------- Send ---------- */
PAGES.send = async (el) => {
  const rows = (await api("/api/drafts")).filter((x) => x.draft.approved);
  const settings = await api("/api/settings");
  const mine = Object.fromEntries(settings.defs.map((s) => [s.key, settings.values[s.key] || ""]));
  const emailCount = rows.filter((x) => x.draft.channel.startsWith("email:")).length;
  const q = queue({
    items: rows, key: (x) => x.draft.id, emptyText: "Nothing approved is waiting to be sent.",
    title: (x) => x.prospect?.company || x.draft.id, subtitle: (x) => `${x.draft.kind} · ${x.draft.channel}`,
    detail: (x) => {
      const d = x.draft; const isEmail = d.channel.startsWith("email:");
      const platform = d.channel;
      const from = mine[platform];
      return h("div", { class: "stack" }, h("h2", {}, x.prospect?.company || d.id),
        h("p", { class: "hint" }, `${d.kind} message, approved by ${d.approvedBy ? d.approvedBy.split("@")[0] : "someone"}.`),
        isEmail ? h("p", {}, h("strong", {}, "To: "), d.channel.replace("email:", ""), h("br"), h("strong", {}, "Subject: "), d.subject || "(none)") : null,
        h("div", { class: "msg" }, d.message),
        isEmail
          ? h("div", { class: "row" }, h("button", { class: "primary", onclick: async () => { const r = await act(() => api(`/api/drafts/${d.id}/send-email`, { method: "POST" }), "Email sent and logged."); if (r) reload(); } }, "Send email now"),
              h("button", { class: "danger", onclick: async () => { const r = await act(() => api(`/api/drafts/${d.id}/discard`, { method: "POST" }), "Draft discarded."); if (r) reload(); } }, "Discard"))
          : h("div", { class: "stack" },
              h("p", { class: "hint" }, from ? `Send it from your ${platform} account: ${from}` : `Send it from your ${platform} business account. Add the handle in Settings so you see a reminder here.`),
              h("div", { class: "row" },
                h("button", { onclick: async () => { try { await navigator.clipboard.writeText(d.message); toast("Message copied."); } catch { toast("Could not copy. Select the text and copy it by hand.", true); } } }, "Copy message"),
                safeUrl(x.prospect?.profile) ? h("a", { class: "btn", href: safeUrl(x.prospect.profile), target: "_blank", rel: "noopener noreferrer" }, "Open profile") : null,
                h("button", { class: "primary", onclick: async () => { const r = await act(() => api(`/api/drafts/${d.id}/mark-sent`, { method: "POST" }), "Logged as sent. Follow-up scheduled."); if (r) reload(); } }, "I sent it")),
              h("p", { class: "hint" }, "Paste it into the app yourself and press send. Then press I sent it so the follow-up is scheduled.")));
    },
  });
  mount(el, head("Send", "Approved messages. Emails go out from here; for DMs you do the final tap.",
    emailCount > 1 ? h("button", { onclick: () => act(async () => { const r = await runJob("send_emails", {}, "Sending emails"); toast(`Sent ${r.sent.length}, skipped ${r.skipped.length}.`); reload(); }) }, `Send all ${emailCount} approved emails`) : null), q);
};

/* ---------- Replies ---------- */
PAGES.replies = async (el) => {
  const [unmatched, prospects] = await Promise.all([api("/api/inbox"), api("/api/prospects")]);
  const needs = prospects.filter((p) => ["Positive", "Needs More Information"].includes(p.response));
  const drafts = new Set((await api("/api/drafts")).map((x) => x.draft.id));
  const list = h("datalist", { id: "pids" }, prospects.map((p) => h("option", { value: p.id }, `${p.company || p.name}`)));
  const statuses = ["Positive", "Needs More Information", "Call Booked", "Not Interested"];
  mount(el, head("Replies", "People who answered you, and messages that are not matched to a prospect yet."), list,
    h("h2", {}, "Waiting for your answer"),
    needs.length ? h("div", { class: "stack" }, needs.map((p) => {
      const ctx = h("textarea", { "aria-label": `What ${p.name} said and what you want to say`, placeholder: "What they said, and what you want to say next", value: (p.convo || "").split("\n").slice(-2).join("\n") });
      return h("div", { class: "panel stack" }, h("h3", {}, `${p.company || p.name} (${p.id})`), statusPill(p.response),
        drafts.has(p.id) ? h("p", { class: "hint" }, "A reply is already drafted. Open Review or Send.") : [ctx, h("button", { onclick: async () => { const r = await act(() => api(`/api/prospects/${p.id}/draft`, { method: "POST", body: { kind: "warm", context: ctx.value } }), "Reply drafted. Find it in Review."); if (r) reload(); } }, "Draft a reply")]);
    })) : h("p", { class: "hint" }, "No one is waiting for a reply."),
    h("h2", { class: "section-gap" }, "Messages not matched to a prospect"),
    unmatched.length ? h("div", { class: "stack" }, unmatched.map((m) => {
      const pid = h("input", { list: "pids", placeholder: "Prospect ID, e.g. IG-004", "aria-label": "Prospect ID" });
      const st = h("select", { "aria-label": "Reply type", value: "Needs More Information" }, statuses.map((s) => h("option", { value: s }, s)));
      return h("div", { class: "panel stack" }, h("p", {}, h("strong", {}, `${m.platform}: `), m.text), h("p", { class: "hint" }, `Looks like: ${m.classification}`),
        h("div", { class: "row" }, pid, st, h("button", { class: "primary", onclick: async () => { const r = await act(() => api(`/api/inbox/${encodeURIComponent(m.id)}/match`, { method: "POST", body: { prospectId: pid.value.trim(), status: st.value } }), "Matched. Future messages from this person are linked automatically."); if (r) reload(); } }, "Match")));
    })) : h("p", { class: "hint" }, "No unmatched messages."));
};

/* ---------- Prospects ---------- */
PAGES.prospects = async (el) => {
  const all = await api("/api/prospects");
  const filters = { q: "", platform: "", research: "", pitch: "" };
  const body = h("div", {});
  const opts = (vals) => [h("option", { value: "" }, "Any"), ...vals.map((v) => h("option", { value: v }, v))];
  const draw = () => {
    const rows = all.filter((p) => (!filters.platform || p.platform === filters.platform) && (!filters.research || p.researchStatus === filters.research) && (!filters.pitch || p.pitch === filters.pitch)
      && (!filters.q || `${p.id} ${p.name} ${p.company} ${p.country} ${p.industry}`.toLowerCase().includes(filters.q.toLowerCase())));
    body.replaceChildren(h("p", { class: "hint" }, `${rows.length} of ${all.length} prospects`), h("div", { class: "table-wrap" }, h("table", {},
      h("thead", {}, h("tr", {}, ["ID", "Business", "Platform", "Country", "Research", "Pitch", "Response"].map((t) => h("th", {}, t)))),
      h("tbody", {}, rows.slice(0, 300).map((p) => h("tr", { class: "click", tabindex: "0", onclick: () => open(p.id), onkeydown: (e) => { if (e.key === "Enter") open(p.id); } },
        h("td", {}, p.id), h("td", {}, p.company || p.name), h("td", {}, p.platform), h("td", {}, p.country), h("td", {}, statusPill(p.researchStatus)), h("td", {}, statusPill(p.pitch)), h("td", {}, p.response ? statusPill(p.response) : ""))))))); 
  };
  const sel = (key, label, vals) => h("div", {}, h("label", {}, label), h("select", { onchange: (e) => { filters[key] = e.target.value; draw(); } }, opts(vals)));
  const add = h("button", { onclick: () => addDialog() }, "Add a prospect by hand");
  mount(el, head("Prospects", "Everything in the pipeline. Open a row to edit it, log a reply or draft a message.", add),
    h("div", { class: "filters" },
      h("div", {}, h("label", {}, "Search"), h("input", { placeholder: "Name, business, country", oninput: (e) => { filters.q = e.target.value; draw(); } })),
      sel("platform", "Platform", ["LinkedIn", "TikTok", "X", "Facebook", "Instagram"]),
      sel("research", "Research", ["Not Started", "Researched", "Qualified", "Disqualified"]),
      sel("pitch", "Pitch", ["Not Started", "Drafting", "Ready to Send", "Sent", "Replied", "Not Interested", "No Response"])), body);
  draw();
};

async function open(id) {
  const d = await api(`/api/prospects/${id}`);
  const p = d.prospect;
  const dlg = h("dialog", { "aria-label": `Prospect ${p.id}`, class: "dlg" });
  const f = {};
  const field = (key, label, wide = false, area = false) => { f[key] = h(area ? "textarea" : "input", { value: p[key] || "" }); return h("div", { class: wide ? "wide" : "" }, h("label", {}, label), f[key]); };
  const status = h("select", { "aria-label": "Reply status" }, ["Positive", "Needs More Information", "Call Booked", "Not Interested", "No Response", "Awaiting Response"].map((s) => h("option", { value: s }, s)));
  const note = h("input", { placeholder: "What did they say? (optional)", "aria-label": "Reply note" });
  const done = (msg) => async (fn) => { const r = await act(fn, msg); if (r) { dlg.close(); reload(); } };
  dlg.append(
    h("div", { class: "stack" }, h("h2", {}, `${p.company || p.name} (${p.id})`), prospectFacts(p),
      h("div", { class: "row" }, statusPill(p.researchStatus), statusPill(p.pitch), p.response ? statusPill(p.response) : null),
      h("div", { class: "fields" }, field("channel", "Outreach channel (email:name@business.com, instagram, facebook, tiktok, x, linkedin)", true), field("notes", "Research notes", true, true), field("proposed", "Proposed service or package"), field("price", "Proposed price and currency"), field("budget", "Budget discussed"), field("outcome", "Final outcome"), field("convo", "Conversation notes", true, true)),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: () => done("Saved.")(() => api(`/api/prospects/${p.id}`, { method: "PATCH", body: Object.fromEntries(Object.keys(f).map((k) => [k, f[k].value])) })) }, "Save changes"),
        h("button", { onclick: () => done("Message drafted. Find it in Review.")(() => api(`/api/prospects/${p.id}/draft`, { method: "POST", body: { kind: "first" } })) }, "Draft first message"),
        h("button", { onclick: () => done("Logged.")(() => api(`/api/prospects/${p.id}/seen`, { method: "POST" })) }, "They saw my message"),
        h("button", { class: "danger", onclick: () => done("Logged. The address is blocked.")(() => api(`/api/prospects/${p.id}/bounce`, { method: "POST" })) }, "Email bounced")),
      h("div", { class: "row" }, status, note, h("button", { onclick: () => done("Reply logged.")(() => api(`/api/prospects/${p.id}/reply`, { method: "POST", body: { status: status.value, note: note.value || undefined } })) }, "Log a reply")),
      d.draft ? h("p", { class: "hint" }, `A ${d.draft.kind} draft exists (${d.draft.approved ? "approved" : "needs review"}).`) : null,
      h("div", { class: "row end" }, h("button", { class: "quiet", onclick: () => dlg.close() }, "Close"))));
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

function addDialog() {
  const dlg = h("dialog", { "aria-label": "Add a prospect", class: "dlg narrow" });
  const v = {};
  const inp = (k, label, type = "text") => { v[k] = h("input", { type }); return h("div", {}, h("label", {}, label), v[k]); };
  v.platform = h("select", { "aria-label": "Platform" }, ["instagram", "facebook", "tiktok", "x", "linkedin"].map((x) => h("option", { value: x }, x)));
  dlg.append(h("form", { class: "stack", onsubmit: async (e) => {
    e.preventDefault();
    const r = await act(() => api("/api/prospects", { method: "POST", body: { platform: v.platform.value, name: v.name.value, company: v.company.value, profile: v.profile.value, website: v.website.value, country: v.country.value, industry: v.industry.value, evidence: v.evidence.value, evurl: v.evurl.value } }), "Prospect added.");
    if (r) { dlg.close(); reload(); }
  } }, h("h2", {}, "Add a prospect"), h("div", {}, h("label", {}, "Platform"), v.platform), inp("name", "Person's name"), inp("company", "Business name"), inp("profile", "Profile link (https://…)", "url"), inp("website", "Website"), inp("country", "Country"), inp("industry", "Industry"), inp("evidence", "Evidence they run an active business"), inp("evurl", "Link to the evidence", "url"),
    h("div", { class: "row" }, h("button", { class: "primary", type: "submit" }, "Add prospect"), h("button", { type: "button", class: "quiet", onclick: () => dlg.close() }, "Cancel"))));
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}

/* ---------- Find leads (discover and batch jobs) ---------- */
PAGES.discover = async (el) => {
  const brief = h("input", { placeholder: "e.g. independent skincare brands that sell online", "aria-label": "What to look for" });
  const country = h("input", { placeholder: "Country (optional)", "aria-label": "Country" });
  const platform = h("select", { "aria-label": "Platform" }, [h("option", { value: "" }, "Any platform"), ...["instagram", "facebook", "tiktok", "x", "linkedin"].map((x) => h("option", { value: x }, x))]);
  const count = h("input", { type: "number", min: "1", max: "8", value: "5", "aria-label": "How many" });
  const out = h("div", { class: "stack" });
  const job = (task, params, label) => () => act(async () => { const r = await runJob(task, params, label); out.replaceChildren(h("h3", {}, `${label}: result`), h("pre", { class: "report" }, JSON.stringify(r, null, 2))); refreshCounts(); });
  mount(el, head("Find leads", "Searches the web, checks every candidate against its sources, and adds only the ones that pass."),
    h("div", { class: "panel stack" }, h("h2", {}, "Search for new prospects"),
      h("div", { class: "fields" }, h("div", { class: "wide" }, h("label", {}, "What to look for"), brief), h("div", {}, h("label", {}, "Country"), country), h("div", {}, h("label", {}, "Platform"), platform), h("div", {}, h("label", {}, "How many"), count)),
      h("div", { class: "row" }, h("button", { class: "primary", onclick: () => { if (brief.value.trim().length < 3) { toast("Describe what to look for first.", true); return; } job("discover", { query: brief.value.trim(), country: country.value || undefined, platform: platform.value || undefined, count: Number(count.value) || 5 }, "Lead search")(); } }, "Search and verify"))),
    h("div", { class: "panel stack" }, h("h2", {}, "Other jobs"),
      h("div", { class: "row" },
        h("button", { onclick: job("research", { limit: 10 }, "Research") }, "Research prospects that are Not Started"),
        h("button", { onclick: job("draft", { limit: 10 }, "Drafting") }, "Draft messages for qualified prospects"),
        h("button", { onclick: job("followups", {}, "Follow-ups") }, "Draft due follow-ups"),
        h("button", { onclick: job("mail", {}, "Mailbox check") }, "Check my mailbox for replies"))),
    out);
};

/* ---------- Performance ---------- */
function renderPerformance(el, d) {
  const table = (cols, rows) => h("div", { class: "table-wrap" }, h("table", {}, h("thead", {}, h("tr", {}, cols.map((c) => h("th", {}, c)))), h("tbody", {}, rows.map((r) => h("tr", {}, r.map((c) => h("td", {}, c)))))));
  mount(el, head("Performance", `Updated ${d.refreshedAt}.`, h("button", { onclick: async () => { const r = await act(() => api("/api/performance?ai=1"), "Conversation tone rated."); if (r) renderPerformance(el, r); } }, "Rate conversation tone with AI")),
    d.health.paused ? h("div", { class: "banner bad" }, `Email sending is paused: ${d.health.reason}`) : h("div", { class: "banner" }, "Email sending is allowed."),
    h("h2", {}, "Funnel"), table(["Stage", "Count", "Share of messages sent"], d.funnel.map((f) => [f.label, f.count, f.rate || ""])),
    h("h2", { class: "section-gap" }, "By platform"), table(["Platform", "Found", "Contacted", "Replied", "Engaged", "Reply rate", "Engaged rate"], d.byPlatform.map((r) => [r.platform, r.found, r.contacted, r.replied, r.engaged, r.replyRate, r.engagedRate])),
    h("h2", { class: "section-gap" }, "Email"), table(["Measure", "Value", "Note"], d.email.map((r) => [r.label, r.value, r.note])),
    h("h2", { class: "section-gap" }, "Conversation scores"), h("p", { class: "hint" }, "0 means nothing or a bad outcome, 100 means won. Opens are a weak signal; replies matter most."),
    d.scores.length ? table(["ID", "Business", "Platform", "Stage", "Score", "Why", "Days to reply", "Tone"], d.scores.map((r) => [r.id, r.company || r.name, r.platform, statusPill(r.stage), r.score, r.signals.join("; "), r.daysToReply ?? "", r.ai])) : h("p", { class: "hint" }, "Scores appear after your first message is sent."));
}
PAGES.performance = async (el) => renderPerformance(el, await api("/api/performance"));

/* ---------- Settings ---------- */
PAGES.settings = async (el) => {
  const s = await api("/api/settings");
  const admin = s.isAdmin;
  const inputs = {};
  const groups = [...new Set(s.defs.map((d) => d.group))];
  const field = (d) => {
    const val = s.values[d.key] ?? "";
    const input = d.type === "textarea" ? h("textarea", { value: val || JSON.stringify(s.defaultTargets || {}, null, 2), disabled: !admin })
      : d.type === "yesno" ? h("select", { disabled: !admin, value: val || "Yes" }, ["Yes", "No"].map((x) => h("option", { value: x }, x)))
      : h("input", { type: d.type === "number" ? "number" : "text", value: val, disabled: !admin });
    inputs[d.key] = input;
    return h("div", { class: d.type === "textarea" ? "wide" : "" }, h("label", {}, d.label), input, d.note ? h("p", { class: "hint" }, d.note) : null);
  };
  const optout = h("input", { type: "email", placeholder: "name@business.com", "aria-label": "Email to block" });
  const newMember = h("input", { type: "email", placeholder: "teammate@email.com", "aria-label": "Team member email" });
  const role = h("select", { "aria-label": "Role" }, ["member", "admin"].map((r) => h("option", { value: r }, r)));
  mount(el, head("Settings", admin ? "Your sender details, accounts, limits and team." : "Only admins can change settings.",
      h("button", { onclick: () => act(async () => { const r = await api("/api/export.xlsx", { raw: true }); const b = await r.blob(); const a = h("a", { href: URL.createObjectURL(b), download: "zeecomedia-prospects.xlsx" }); document.body.append(a); a.click(); a.remove(); }) }, "Download prospects as Excel")),
    s.paused ? h("div", { class: "banner bad" }, `Email sending is paused: ${s.paused.reason}.`, admin ? h("button", { onclick: async () => { const r = await act(() => api("/api/settings/resume-email", { method: "POST" }), "Email sending resumed."); if (r) reload(); } }, "Resume email sending") : null) : null,
    groups.map((g) => h("div", { class: "panel stack gap" }, h("h2", {}, g), h("div", { class: "fields" }, s.defs.filter((d) => d.group === g).map(field)))),
    admin ? h("button", { class: "primary", onclick: async () => { const r = await act(() => api("/api/settings", { method: "PUT", body: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value])) }), "Settings saved."); if (r) reload(); } }, "Save settings") : null,
    h("div", { class: "panel stack section-gap" }, h("h2", {}, "People who must never be contacted"),
      h("p", { class: "hint" }, s.suppression.length ? `${s.suppression.length} blocked: ${s.suppression.slice(0, 8).join(", ")}${s.suppression.length > 8 ? "…" : ""}` : "No one yet. Bounces, complaints and unsubscribes are added automatically."),
      h("div", { class: "row" }, optout, h("button", { onclick: async () => { const r = await act(() => api("/api/suppression", { method: "POST", body: { email: optout.value.trim() } }), "Blocked."); if (r) reload(); } }, "Never contact this address"))),
    admin ? h("div", { class: "panel stack section-gap" }, h("h2", {}, "Team"),
      h("ul", {}, s.members.map((m) => h("li", {}, `${m.email} (${m.role}) `, m.email === me.email ? null : h("button", { class: "quiet", onclick: async () => { const r = await act(() => api(`/api/members/${encodeURIComponent(m.email)}`, { method: "DELETE" }), "Removed."); if (r) reload(); } }, "Remove")))),
      h("p", { class: "hint" }, "Create the person's login in Supabase (Authentication > Users > Invite user), then add their email here."),
      h("div", { class: "row" }, newMember, role, h("button", { onclick: async () => { const r = await act(() => api("/api/members", { method: "POST", body: { email: newMember.value.trim(), role: role.value } }), "Added."); if (r) reload(); } }, "Add to team"))) : null);
};

/* ---------- boot ---------- */
async function boot() {
  let conf;
  try { conf = await (await fetch("/api/public-config")).json(); } catch { $app.replaceChildren(h("div", { class: "banner bad" }, "The server did not answer. Check that the site deployed with its functions.")); return; }
  if (!conf.supabaseUrl || !conf.supabaseAnonKey) { $app.replaceChildren(h("div", { class: "banner bad" }, "Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY in Netlify, then redeploy.")); return; }
  supa ||= createClient(conf.supabaseUrl, conf.supabaseAnonKey);
  const { data } = await supa.auth.getSession();
  if (!data.session) { await showLogin(); return; }
  try { me = await api("/api/me"); }
  catch (e) {
    if (e.message === "signed out") return;
    await showLogin(`Signed in, but the server failed: ${e.message}`); return;
  }
  shell();
  route();
}

window.addEventListener("hashchange", route);
boot();
