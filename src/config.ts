const env = process.env;
const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

/** Runtime configuration. Secrets come only from environment variables. Everything else can be edited on the Settings page. */
export const cfg = {
  geminiApiKey: env.GEMINI_API_KEY ?? "",
  geminiModel: env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  siteUrl: (env.SITE_URL ?? env.URL ?? "").replace(/\/$/, ""),
  cronSecret: env.CRON_SECRET ?? "",
  supabaseUrl: env.SUPABASE_URL ?? "",
  supabaseAnonKey: env.SUPABASE_ANON_KEY ?? "",

  senderName: env.SENDER_NAME ?? "",
  companyName: env.COMPANY_NAME ?? "Zeecomedia Tech Enterprise",
  companyAddress: env.COMPANY_ADDRESS ?? "",
  replyTo: env.REPLY_TO ?? "",
  website: env.COMPANY_WEBSITE ?? "https://www.zeecomedia.net",
  portfolio: env.COMPANY_PORTFOLIO ?? "https://zeecomedia.netlify.app",
  profiles: { instagram: "", facebook: "", tiktok: "", x: "", linkedin: "" } as Record<string, string>,
  metaIds: { pageId: "", instagramId: "" },
  channelsEnabled: { email: true, instagram: true, facebook: true, tiktok: true, x: true, linkedin: true } as Record<string, boolean>,
  signatureHandles: true,
  maxEmailsPerDay: num(env.MAX_EMAILS_PER_DAY, 20),
  emailDelaySeconds: num(env.EMAIL_DELAY_SECONDS, 45),
  firstFollowUpDays: num(env.FIRST_FOLLOWUP_DAYS, 5),
  nextFollowUpDays: num(env.NEXT_FOLLOWUP_DAYS, 7),
  bounceThresholdPct: num(env.BOUNCE_PAUSE_PCT, 5),
  pauseOnSpam: true,

  smtp: { host: env.SMTP_HOST ?? "", port: num(env.SMTP_PORT, 587), secure: env.SMTP_SECURE === "true", user: env.SMTP_USER ?? "", pass: env.SMTP_PASS ?? "" },
  brevo: { apiKey: env.BREVO_API_KEY ?? "", senderEmail: env.BREVO_SENDER_EMAIL ?? "", senderName: env.BREVO_SENDER_NAME ?? "", webhookSecret: env.BREVO_WEBHOOK_SECRET ?? "" },
  imap: { host: env.IMAP_HOST ?? "", port: num(env.IMAP_PORT, 993), user: env.IMAP_USER ?? "", pass: env.IMAP_PASS ?? "", folder: env.IMAP_FOLDER ?? "INBOX" },
  meta: { verifyToken: env.META_VERIFY_TOKEN ?? "", appSecret: env.META_APP_SECRET ?? "", pageAccessToken: env.META_PAGE_ACCESS_TOKEN ?? "", graphVersion: env.GRAPH_VERSION ?? "v21.0", autoAck: env.META_AUTO_ACK === "true" },
};

export interface Targets {
  markets: string[];
  sectors: string[];
  platformPriority: string[];
  dailyNewLeads: number;
  maxResearchPerDay: number;
  maxDraftsPerDay: number;
  notes: string;
}

export const DEFAULT_TARGETS: Targets = {
  markets: ["United Kingdom", "United States", "Canada", "Australia", "Ireland", "Ghana", "Kenya", "South Africa"],
  sectors: [
    "e-commerce and online retail", "beauty, skincare and fashion brands", "real estate agencies and developers",
    "professional services (accountants, clinics, consultants)", "coaches, course creators and online educators",
    "restaurants, cafes and hospitality", "fitness, wellness and salon businesses",
  ],
  platformPriority: ["instagram", "facebook", "tiktok", "x", "linkedin"],
  dailyNewLeads: 10,
  maxResearchPerDay: 15,
  maxDraftsPerDay: 10,
  notes: "Prefer owner-led businesses with visible commercial activity in the last 12 months. Avoid web, SEO, social-media and marketing agencies (competitors), recruiters, and very large brands. Add Nigeria to markets if you want it included.",
};

export interface SettingDef { key: string; label: string; note: string; type: "text" | "number" | "yesno" | "textarea"; group: string }

export const SETTING_DEFS: SettingDef[] = [
  { key: "sender_name", label: "Your name (sender)", note: "Used in sign-offs and as the email From name.", type: "text", group: "Sender" },
  { key: "company_name", label: "Company name", note: "Shown in the email footer.", type: "text", group: "Sender" },
  { key: "company_address", label: "Company postal address", note: "Required in the footer of commercial email by law in many countries (UK, US, EU, Canada, Australia).", type: "text", group: "Sender" },
  { key: "reply_to", label: "Reply-to email", note: "Where email replies go. Also used for the unsubscribe header.", type: "text", group: "Sender" },
  { key: "website", label: "Website", note: "", type: "text", group: "Sender" },
  { key: "portfolio", label: "Portfolio", note: "", type: "text", group: "Sender" },
  { key: "instagram", label: "Instagram handle", note: "Your business account, e.g. @zeecomedia. DMs should be sent from this account.", type: "text", group: "Your accounts" },
  { key: "facebook", label: "Facebook page URL", note: "Full link to your business page.", type: "text", group: "Your accounts" },
  { key: "tiktok", label: "TikTok handle", note: "e.g. @zeecomedia", type: "text", group: "Your accounts" },
  { key: "x", label: "X handle", note: "e.g. @zeecomedia", type: "text", group: "Your accounts" },
  { key: "linkedin", label: "LinkedIn page URL", note: "Company page or your profile link.", type: "text", group: "Your accounts" },
  { key: "meta_page_id", label: "Facebook Page ID", note: "Optional, not secret. If set, the reply webhook ignores events for other pages.", type: "text", group: "Your accounts" },
  { key: "meta_instagram_id", label: "Instagram business account ID", note: "Optional, not secret.", type: "text", group: "Your accounts" },
  { key: "signature_handles", label: "Add social links to email signature", note: "Lets prospects check you are a real business. Email only, never DMs.", type: "yesno", group: "Your accounts" },
  { key: "channel_email", label: "Email enabled", note: "Switch a channel off to stop drafting and sending on it.", type: "yesno", group: "Channels" },
  { key: "channel_instagram", label: "Instagram enabled", note: "", type: "yesno", group: "Channels" },
  { key: "channel_facebook", label: "Facebook enabled", note: "", type: "yesno", group: "Channels" },
  { key: "channel_tiktok", label: "TikTok enabled", note: "", type: "yesno", group: "Channels" },
  { key: "channel_x", label: "X enabled", note: "", type: "yesno", group: "Channels" },
  { key: "channel_linkedin", label: "LinkedIn enabled", note: "", type: "yesno", group: "Channels" },
  { key: "max_emails_per_day", label: "Max emails per day", note: "Keep this low while your domain is new (10 to 20).", type: "number", group: "Sending limits" },
  { key: "email_delay_seconds", label: "Seconds between emails", note: "Used when sending a batch.", type: "number", group: "Sending limits" },
  { key: "first_followup_days", label: "First follow-up after (days)", note: "", type: "number", group: "Sending limits" },
  { key: "next_followup_days", label: "Later follow-ups every (days)", note: "", type: "number", group: "Sending limits" },
  { key: "bounce_pause_pct", label: "Pause email if bounce rate above (%)", note: "Checked once at least 10 emails are sent.", type: "number", group: "Sending limits" },
  { key: "pause_on_spam", label: "Pause email on any spam complaint", note: "Recommended: Yes.", type: "yesno", group: "Sending limits" },
  { key: "targets", label: "Lead targets (JSON)", note: "Markets, sectors, platform priority and daily quotas the agent works to.", type: "textarea", group: "Agent" },
];

/** Applies saved settings over the environment defaults. Blank values keep the default. */
export function applySettings(s: Record<string, string>): void {
  const t = (k: string) => (s[k] ?? "").trim();
  const n = (k: string, d: number) => (t(k) !== "" && !Number.isNaN(Number(t(k))) ? Number(t(k)) : d);
  const yes = (k: string, d: boolean) => (t(k) ? /^y/i.test(t(k)) : d);
  if (t("sender_name")) cfg.senderName = t("sender_name");
  if (t("company_name")) cfg.companyName = t("company_name");
  if (t("company_address")) cfg.companyAddress = t("company_address");
  if (t("reply_to")) cfg.replyTo = t("reply_to");
  if (t("website")) cfg.website = t("website");
  if (t("portfolio")) cfg.portfolio = t("portfolio");
  cfg.profiles = { instagram: t("instagram"), facebook: t("facebook"), tiktok: t("tiktok"), x: t("x"), linkedin: t("linkedin") };
  cfg.metaIds = { pageId: t("meta_page_id"), instagramId: t("meta_instagram_id") };
  cfg.signatureHandles = yes("signature_handles", true);
  for (const c of ["email", "instagram", "facebook", "tiktok", "x", "linkedin"]) cfg.channelsEnabled[c] = yes(`channel_${c}`, true);
  cfg.maxEmailsPerDay = n("max_emails_per_day", cfg.maxEmailsPerDay);
  cfg.emailDelaySeconds = n("email_delay_seconds", cfg.emailDelaySeconds);
  cfg.firstFollowUpDays = n("first_followup_days", cfg.firstFollowUpDays);
  cfg.nextFollowUpDays = n("next_followup_days", cfg.nextFollowUpDays);
  cfg.bounceThresholdPct = n("bounce_pause_pct", cfg.bounceThresholdPct);
  cfg.pauseOnSpam = yes("pause_on_spam", true);
}

export function parseTargets(raw: string | undefined): Targets {
  if (!raw?.trim()) return DEFAULT_TARGETS;
  try { return { ...DEFAULT_TARGETS, ...JSON.parse(raw) }; } catch { return DEFAULT_TARGETS; }
}
