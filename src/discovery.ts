import { z } from "zod";
import { auditWebsite, fetchPage, isPublicHttpUrl, normalizeUrl, type SiteAudit } from "./audit.js";
import { groundedSearch } from "./gemini.js";
import { PLATFORMS, type PlatformKey, type Prospect, type Workspace } from "./repo.js";
import { todayIso } from "./ctx.js";

export const SERVICES = [
  "Custom Website and Web Application Development", "AI Solutions and Integration", "Business Process Automation",
  "SEO, AEO and AI Search Optimisation", "AI-Powered Video and Image Creation", "Mobile Application Development",
  "E-commerce Development", "Technical Consultation and System Integration",
];

const CandidateSchema = z.object({
  name: z.string().min(2),
  company: z.string().default(""),
  platform: z.enum(["instagram", "facebook", "tiktok", "x", "linkedin"]),
  profile_url: z.string().url(),
  website: z.string().default(""),
  country: z.string().default(""),
  industry: z.string().default(""),
  role: z.string().default(""),
  description: z.string().default(""),
  evidence: z.string().min(10),
  relevant_activity: z.string().default(""),
  evidence_url: z.string().url(),
  followers: z.string().default(""),
  services: z.array(z.string()).default([]),
  opportunity: z.string().default(""),
  intent: z.string().default(""),
  problem: z.string().default(""),
});
export type Candidate = z.infer<typeof CandidateSchema>;

export interface DiscoveryBrief {
  query: string;
  country?: string;
  platform?: PlatformKey;
  count: number;
}

export interface DiscoveryResult {
  added: Array<{ id: string; name: string; platform: string }>;
  rejected: Array<{ name: string; reason: string }>;
}

const EXCLUDED = /(recruit|staffing|job board|web ?design|web development agency|software (house|development)|digital marketing agency|seo agency|social media (agency|management)|marketing agency|branding agency|creative agency|app development|it consult)/i;
const RESERVED_SEGMENTS = new Set(["explore", "p", "reel", "reels", "hashtag", "search", "share", "sharer", "intent", "home", "login", "tags", "pages", "groups", "watch", "events", "stories", "i"]);

/** Returns the account handle or id if the URL is a plausible profile URL for that platform, else null. */
export function profileHandle(platform: PlatformKey, raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const host = u.hostname.replace(/^www\.|^m\./, "").replace(/^[a-z]{2}\.(?=linkedin)/, "");
  const seg = u.pathname.split("/").filter(Boolean);
  if (!seg.length) return null;
  const first = seg[0].toLowerCase();
  switch (platform) {
    case "instagram":
      return host === "instagram.com" && !RESERVED_SEGMENTS.has(first) && /^[a-z0-9._]{1,30}$/.test(first) ? first : null;
    case "tiktok": {
      if (host !== "tiktok.com" || !first.startsWith("@")) return null;
      const h = first.slice(1);
      return /^[a-z0-9._]{2,24}$/.test(h) ? h : null;
    }
    case "x":
      return (host === "x.com" || host === "twitter.com") && !RESERVED_SEGMENTS.has(first) && /^[a-z0-9_]{1,15}$/.test(first) ? first : null;
    case "facebook": {
      if (host !== "facebook.com") return null;
      if (first === "people" && seg[2] && /^\d+$/.test(seg[2])) return seg[2];
      if (first === "profile.php") return u.searchParams.get("id");
      return !RESERVED_SEGMENTS.has(first) && /^[a-z0-9.\-]{3,}$/.test(first) ? first : null;
    }
    case "linkedin":
      return host === "linkedin.com" && (first === "in" || first === "company") && seg[1] ? seg[1].toLowerCase() : null;
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");
const domainOf = (u: string) => { try { return new URL(normalizeUrl(u)).hostname.replace(/^www\./, ""); } catch { return ""; } };

export interface DedupeIndex { has(c: Candidate, handle: string): string | null; add(c: Candidate, handle: string): void }
export function buildDedupeIndex(existing: Prospect[]): DedupeIndex {
  const handles = new Set<string>();
  const domains = new Set<string>();
  const names = new Set<string>();
  const addProspect = (profile: string, website: string, company: string, name: string, platform: string) => {
    const key = platform.toLowerCase() as PlatformKey;
    const h = PLATFORMS[key] ? profileHandle(key, profile.split(" ")[0]) : null;
    if (h) handles.add(`${key}:${h}`);
    const d = domainOf(website.split(" ")[0] ?? "");
    if (d && !/linktr\.ee|wixsite\.com|beacons\.ai/.test(d)) domains.add(d);
    if (company && !/verification/i.test(company)) names.add(norm(company));
    if (name && !/verification|not identified|not named/i.test(name)) names.add(norm(name));
  };
  for (const p of existing) addProspect(p.profile, p.website, p.company, p.name, p.platform);
  return {
    has(c, handle) {
      if (handles.has(`${c.platform}:${handle.toLowerCase()}`)) return "already in tracker (same profile)";
      const d = domainOf(c.website);
      if (d && domains.has(d)) return "already in tracker (same website)";
      if (c.company && names.has(norm(c.company))) return "already in tracker (same business name)";
      return null;
    },
    add(c, handle) {
      handles.add(`${c.platform}:${handle.toLowerCase()}`);
      const d = domainOf(c.website);
      if (d) domains.add(d);
      if (c.company) names.add(norm(c.company));
    },
  };
}

const SEARCH_SYSTEM = `You are a careful B2B research assistant for a digital agency. Use Google Search to find REAL small and medium businesses that could use website, e-commerce, automation, AI, SEO or video services.
Rules:
- Only include businesses you actually found in search results. Never guess or construct a profile URL, handle, website or email.
- Each candidate needs evidence_url: a real, public web page (article, the business website, a directory or press page) that mentions the business or person by name AND that links to or names their social handle.
- Prefer owner-led businesses with commercial activity in 2025-2026. Exclude web, design, SEO, social-media or marketing agencies, recruiters, job boards, motivational accounts, very large brands.
- Describe opportunities only as hypotheses that follow from the evidence. Never claim their website or business has a problem unless the evidence says so.
- If unsure about a field, leave it as an empty string. If you cannot find enough real candidates, return fewer.
Return ONLY a JSON array (no prose, no markdown fences). Each item:
{"name","company","platform" (instagram|facebook|tiktok|x|linkedin),"profile_url","website","country","industry","role","description","evidence","relevant_activity","evidence_url","followers","services" (array chosen from: ${SERVICES.join(" | ")}),"opportunity","intent","problem"}`;

export async function findCandidates(brief: DiscoveryBrief, known: string[]): Promise<Candidate[]> {
  if (process.env.GEMINI_FAKE === "1") return fakeCandidates();
  const prompt = `Find up to ${brief.count * 2} candidates.
Brief: ${brief.query}
${brief.country ? `Country: ${brief.country}\n` : ""}${brief.platform ? `Platform: ${brief.platform} (profile_url must be a ${brief.platform} profile)\n` : "Platform: any of instagram, facebook, tiktok, x, linkedin.\n"}
Skip anything already known: ${known.slice(0, 120).join("; ") || "(none)"}`;
  const text = await groundedSearch(SEARCH_SYSTEM, prompt);
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return [];
  let raw: unknown;
  try { raw = JSON.parse(m[0]); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => { const p = CandidateSchema.safeParse(r); return p.success ? [p.data] : []; });
}

function fakeCandidates(): Candidate[] {
  const base = process.env.FAKE_BASE_URL ?? "http://127.0.0.1:0";
  const common = { company: "", website: "", country: "United Kingdom", industry: "Florist", role: "Founder", description: "", relevant_activity: "", followers: "", services: [SERVICES[6]], opportunity: "", intent: "", problem: "" };
  return [
    { ...common, name: "Acme Florist", company: "Acme Florist", platform: "instagram", profile_url: "https://www.instagram.com/acmeflorist/", website: `${base}/site`, evidence: "Local florist profiled in a regional business feature.", evidence_url: `${base}/evidence` },
    { ...common, name: "Ghost Shop", company: "Ghost Shop", platform: "instagram", profile_url: "https://www.instagram.com/ghostshop/", evidence: "Invented business that the evidence page does not mention.", evidence_url: `${base}/evidence` },
    { ...common, name: "Acme Florist", company: "Acme Florist Studio", platform: "instagram", profile_url: "https://www.instagram.com/wrong_handle/", evidence: "Real name but a handle that is not on the evidence page.", evidence_url: `${base}/evidence` },
    { ...common, name: "Pixel Web Agency", company: "Pixel Web Agency", industry: "Web design agency", platform: "instagram", profile_url: "https://www.instagram.com/pixelweb/", evidence: "A competitor that should be excluded.", evidence_url: `${base}/evidence` },
    { ...common, name: "Dr. Adetola Adegoke", company: "Yokuro Skincare", platform: "instagram", profile_url: "https://www.instagram.com/yokuroskin/", evidence: "Already in the tracker so it should be skipped.", evidence_url: `${base}/evidence` },
    { ...common, name: "Bad Link", company: "Bad Link", platform: "instagram", profile_url: "https://www.instagram.com/explore/", evidence: "Not a real profile URL.", evidence_url: `${base}/evidence` },
  ];
}

export interface Verification { ok: boolean; reason?: string; notes: string[]; website: string; audit?: SiteAudit }

export async function verifyCandidate(c: Candidate, handle: string): Promise<Verification> {
  const notes: string[] = [];
  const reject = (reason: string): Verification => ({ ok: false, reason, notes, website: "" });

  if (EXCLUDED.test(`${c.industry} ${c.company} ${c.description}`)) return reject("excluded type (competitor, recruiter or agency)");
  if (!isPublicHttpUrl(c.evidence_url)) return reject("evidence URL is not a public web page");
  if (profileHandle(c.platform, c.evidence_url)) return reject("evidence must be a fetchable web page, not the social profile itself");

  const ev = await fetchPage(c.evidence_url);
  if (!ev.ok) return reject(`evidence page did not load (${ev.error})`);
  const hay = norm(ev.text);
  const mentioned = [c.company, c.name].filter(Boolean).find((n) => n.length > 2 && hay.includes(norm(n)));
  if (!mentioned) return reject("evidence page does not mention the business or person by name");
  notes.push(`Evidence page loads and mentions "${mentioned}".`);

  let website = c.website && isPublicHttpUrl(normalizeUrl(c.website)) ? normalizeUrl(c.website) : "";
  let audit: SiteAudit | undefined;
  let siteHtml = "";
  if (website) {
    const page = await fetchPage(website);
    if (page.ok) {
      siteHtml = page.html.toLowerCase();
      audit = await auditWebsite(website);
      notes.push(`Website loads (${audit.platform ?? "platform not detected"}).`);
    } else {
      notes.push(`Website listed by research did not load (${page.error}); left blank.`);
      website = "";
    }
  }

  if (c.platform !== "linkedin") {
    const h = handle.toLowerCase();
    if (!ev.html.toLowerCase().includes(h) && !siteHtml.includes(h)) return reject(`handle "${handle}" not found on the evidence page or website`);
    notes.push(`Handle "${handle}" appears on the evidence page or website.`);
  } else {
    notes.push("LinkedIn profile could not be machine-verified (login wall). Check it manually.");
  }
  return { ok: true, notes, website, audit };
}

export async function discover(ws: Workspace, brief: DiscoveryBrief): Promise<DiscoveryResult> {
  const result: DiscoveryResult = { added: [], rejected: [] };
  const existing = await ws.all();
  const index = buildDedupeIndex(existing);
  const known = existing.map((p) => p.company || p.name).filter((n) => n && !/verification|not identified/i.test(n));
  const candidates = await findCandidates(brief, known);
  const today = todayIso();

  for (const c of candidates) {
    if (result.added.length >= brief.count) break;
    const label = c.company || c.name;
    if (brief.platform && c.platform !== brief.platform) { result.rejected.push({ name: label, reason: `wrong platform (${c.platform})` }); continue; }
    const handle = profileHandle(c.platform, c.profile_url);
    if (!handle) { result.rejected.push({ name: label, reason: "profile URL is not a valid profile link" }); continue; }
    const dup = index.has(c, handle);
    if (dup) { result.rejected.push({ name: label, reason: dup }); continue; }
    const v = await verifyCandidate(c, handle);
    if (!v.ok) { result.rejected.push({ name: label, reason: v.reason ?? "failed verification" }); continue; }

    const services = c.services.filter((s) => SERVICES.includes(s));
    const notes = [
      `Found by automated research on ${today} (brief: "${brief.query}"). A human must still verify everything.`,
      ...v.notes,
      ...(v.audit?.observations ?? []),
    ].join(" ");
    const id = await ws.add(c.platform, {
      name: c.name, company: c.company, profile: c.profile_url, website: v.website, country: c.country, industry: c.industry,
      role: c.role, desc: c.description, followers: c.followers, evidence: c.evidence, post: c.relevant_activity, evurl: c.evidence_url,
      service: services.join("; "), opp: c.opportunity, intent: c.intent, problem: c.problem,
      researchDate: today, researchStatus: "Not Started", pitch: "Not Started", next: "Research Prospect", notes,
    });
    index.add(c, handle);
    result.added.push({ id, name: label, platform: c.platform });
  }
  return result;
}
