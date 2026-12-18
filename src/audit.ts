import { cfg } from "./config.js";

export interface FetchResult {
  ok: boolean;
  status?: number;
  ms?: number;
  finalUrl?: string;
  html: string;
  text: string;
  error?: string;
}

const PRIVATE_HOST = /^(localhost|.*\.local|.*\.internal|0\.0\.0\.0|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|\[?::1\]?)$/i;

/** Blocks non-http(s) and private/internal addresses, because URLs come from an AI model and from web pages. */
export function isPublicHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return false;
    if (process.env.ALLOW_LOCAL_FETCH === "1") return true;
    return !PRIVATE_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

export function normalizeUrl(raw: string): string {
  const t = raw.trim().split(/\s+/)[0];
  if (!t) return "";
  return /^https?:\/\//i.test(t) ? t : `https://${t}`;
}

const stripTags = (html: string) =>
  html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

export async function fetchPage(url: string): Promise<FetchResult> {
  const empty = { html: "", text: "" };
  if (!isPublicHttpUrl(url)) return { ok: false, ...empty, error: "not a public http(s) URL" };
  const started = Date.now();
  try {
    const res = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(12000),
      headers: { "User-Agent": `ZeecomediaResearchBot/1.0 (+${cfg.website})`, Accept: "text/html,application/xhtml+xml" },
    });
    const ms = Date.now() - started;
    const finalUrl = res.url;
    if (!isPublicHttpUrl(finalUrl)) return { ok: false, status: res.status, ...empty, error: "redirected to a non-public address" };
    const type = res.headers.get("content-type") ?? "";
    if (!res.ok) return { ok: false, status: res.status, ms, finalUrl, ...empty, error: `HTTP ${res.status}` };
    if (!/html|text|xml/i.test(type)) return { ok: true, status: res.status, ms, finalUrl, ...empty };
    const html = (await res.text()).slice(0, 1_500_000);
    return { ok: true, status: res.status, ms, finalUrl, html, text: stripTags(html) };
  } catch (e) {
    return { ok: false, ...empty, error: (e as Error).name === "TimeoutError" ? "timed out after 12s" : (e as Error).message };
  }
}

export interface SiteAudit {
  url: string;
  ok: boolean;
  error?: string;
  ms?: number;
  https: boolean;
  title?: string;
  platform?: string;
  hasViewport: boolean;
  hasMetaDescription: boolean;
  signals: { booking: boolean; cart: boolean; whatsapp: boolean; contactForm: boolean; chat: boolean };
  emails: string[];
  socials: string[];
  observations: string[];
}

export async function auditWebsite(rawUrl: string): Promise<SiteAudit> {
  const url = normalizeUrl(rawUrl);
  const r = await fetchPage(url);
  const base: SiteAudit = {
    url, ok: r.ok, error: r.error, ms: r.ms, https: url.startsWith("https://"),
    hasViewport: false, hasMetaDescription: false,
    signals: { booking: false, cart: false, whatsapp: false, contactForm: false, chat: false },
    emails: [], socials: [], observations: [],
  };
  if (!r.ok) {
    base.observations.push(`Website could not be loaded (${r.error ?? "unknown error"}).`);
    return base;
  }
  const h = r.html.toLowerCase();
  const host = new URL(r.finalUrl ?? url).hostname;
  base.title = r.html.match(/<title[^>]*>([^<]{1,160})<\/title>/i)?.[1]?.trim();
  base.hasViewport = /<meta[^>]+name=["']viewport["']/i.test(r.html);
  base.hasMetaDescription = /<meta[^>]+name=["']description["']/i.test(r.html);
  base.signals = {
    booking: /book (now|online|an? )|appointment|reservation|schedule a (call|visit)|calendly|acuity|fresha|treatwell/.test(h),
    cart: /add to (cart|bag|basket)|checkout|\/cart|shopping cart|woocommerce|shopify/.test(h),
    whatsapp: /wa\.me\/|api\.whatsapp\.com|whatsapp/.test(h),
    contactForm: /<form[\s\S]{0,2000}?(email|message)/.test(h),
    chat: /tawk\.to|intercom|drift\.com|crisp\.chat|tidio|livechat|hubspot.*chat/.test(h),
  };
  base.platform = /linktr\.ee|beacons\.ai|bio\.link/.test(host) ? "link-in-bio page (not a full website)"
    : /wp-content|wordpress/.test(h) ? "WordPress"
    : /cdn\.shopify|shopify/.test(h) ? "Shopify"
    : /wixsite\.com|wix\.com|wixstatic/.test(h + host) ? "Wix"
    : /squarespace/.test(h) ? "Squarespace"
    : /webflow/.test(h) ? "Webflow" : undefined;
  const emails = new Set<string>();
  for (const m of r.html.matchAll(/mailto:([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) emails.add(m[1].toLowerCase());
  base.emails = [...emails].slice(0, 3);
  base.socials = [...new Set([...r.html.matchAll(/https?:\/\/(?:www\.)?(instagram|facebook|tiktok|linkedin|x|twitter)\.com\/[A-Za-z0-9._@\/-]+/gi)].map((m) => m[0]))].slice(0, 6);

  const o = base.observations;
  o.push(`Homepage responded in ${((r.ms ?? 0) / 1000).toFixed(1)}s${base.https ? "" : " over plain http (no https)"}.`);
  if (base.platform) o.push(`Appears to be built on: ${base.platform}.`);
  if (!base.hasViewport) o.push("No mobile viewport tag found on the homepage.");
  if (!base.hasMetaDescription) o.push("No meta description found on the homepage.");
  const found = Object.entries(base.signals).filter(([, v]) => v).map(([k]) => k);
  o.push(found.length ? `Homepage mentions: ${found.join(", ")}.` : "No booking, cart, WhatsApp, contact-form or live-chat signals found on the homepage.");
  if (base.emails.length) o.push(`Published contact email: ${base.emails.join(", ")}.`);
  return base;
}
