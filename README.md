# Zeecomedia outreach desk (Netlify + Supabase)

A web app for finding, researching and contacting prospects, with a Gemini agent that does the legwork and people who make every decision that matters.

- **Netlify** hosts the dashboard (`public/`) and the server code (`netlify/functions/`).
- **Supabase** stores everything (Postgres) and signs your team in (Auth).
- **Gemini** finds leads, researches them and drafts messages.

## What is automatic and what is yours

| | Who |
|---|---|
| Find and verify new leads every morning (06:00 UTC) | Agent |
| Research them (website check, fit score) | Agent |
| Draft first messages, follow-ups and replies | Agent |
| Read your mailbox for replies and bounces (every 6 hours, if IMAP is set) | Agent |
| Close prospects after 3 unanswered follow-ups, block bad addresses, pause email if complaints or bounces spike | System |
| **Decide who is worth contacting** (Qualify page) | You |
| **Approve every message** (Review page) | You |
| **Send**: email goes out from the Send page; DMs you paste and send yourself (Copy message, Open profile, I sent it) | You |
| Negotiate and book calls | You |

The agent has no tool to qualify, approve, send or change opt-outs. Instagram, Facebook, TikTok and X do not allow automated first messages to people who have not contacted you, so DMs stay a manual tap.

## How it fits on Netlify

| Piece | Where | Limit that matters |
|---|---|---|
| Dashboard | `public/` (static) | none |
| API (`/api/*`) | `netlify/functions/api.mts` | requests should finish in about 30 seconds, so each is a single quick action |
| Long work (daily agent, lead search, research, batch drafting, mailbox check, batch email) | `jobs-background.mts` | up to 15 minutes; the dashboard shows progress and the agent stops itself a minute early |
| Daily start | `daily-schedule.mts` (cron 06:00 UTC) | scheduled functions get about 30 seconds, so it only starts the background job |
| Mailbox check | `mail-schedule.mts` (every 6 hours) | same |
| Instagram/Facebook replies | `meta-webhook.mts` at `/webhooks/meta` | none |
| Brevo events | `brevo-webhook.mts` at `/webhooks/brevo` | none |

Netlify's docs list background and scheduled functions as available on all plans. Scheduled functions run only on your published production deploy.

## Setup (about 30 minutes)

### 1. Supabase
1. Create a project at supabase.com (pick a region near you).
2. **SQL Editor > New query**, paste all of `supabase/schema.sql`, **Run**.
3. Add yourself as the first admin (use your real email):
   ```sql
   insert into members (email, role) values ('you@example.com', 'admin');
   ```
4. **Authentication > Sign In / Providers > Email**: turn **off** "Allow new users to sign up". Only people you create can log in.
5. **Authentication > Users > Add user**: create your login with your email and a password, and tick **Auto confirm user** (the app only admits confirmed emails).
6. **Authentication > URL Configuration**: set **Site URL** to your Netlify address (after step 2 below).
7. Collect three values: **Project URL** and **anon public key** (Project settings > API), and the **Transaction pooler** connection string (click **Connect** at the top; port 6543) with your database password filled in.

### 2. Netlify
1. Put this folder in a **private** GitHub repository (never public: it handles prospect data).
2. Netlify > **Add new project > Import from Git**. The settings come from `netlify.toml`.
3. **Site configuration > Environment variables**: add everything in `.env.example` marked Required (and any optional ones you use). Tick **Contains secret values** for passwords and keys. `CRON_SECRET` is any long random string. `SITE_URL` is your live address.
4. **Deploy**. Open the site, sign in, go to **Settings** and fill in your name, company address and social accounts.

### 3. Bring your existing prospects
On your computer, in this folder:
```bash
npm install
SUPABASE_DB_URL="<your pooler connection string>" npm run import -- import/Zeecomedia_Client_Prospecting_Tracker.xlsx
```
This loads the 64 prospects from the tracker. Safe to re-run (existing IDs are skipped). The `import/` folder is git-ignored; do not commit the file.

### 4. Optional connections
- **Cold email**: fill `SMTP_*` for your own mailbox on your own domain (set SPF, DKIM and DMARC; start with 10 to 20 emails a day).
- **Brevo (warm email only)**: set `BREVO_*`. In Brevo add a transactional webhook to `https://YOUR-SITE/webhooks/brevo?token=YOUR_BREVO_WEBHOOK_SECRET`. Brevo's policy requires recipients to expect your email, so the app never sends cold email through it.
- **Instagram/Facebook replies**: in your Meta app, set the callback URL to `https://YOUR-SITE/webhooks/meta`, the verify token to `META_VERIFY_TOKEN`, subscribe to **messages**, and set `META_APP_SECRET`.
- **Mailbox reading**: set `IMAP_*` (for Gmail use an app password).

### 5. Check it works
Open **Find leads** and run a search with count 3. Open **Today** and press **Run the agent now**. In Netlify, **Logs > Functions** shows what ran, and a scheduled function can be started with **Run now** on the Functions page.

## Daily use
1. **Today** tells you what is waiting.
2. **Qualify**: open the profile and the evidence, then Qualify or Disqualify. The research is automated and can be wrong.
3. **Review**: read and edit each draft, then Approve. A message with a `[placeholder]` cannot be approved.
4. **Send**: press Send email, or Copy message, Open profile, send it in the app, then I sent it.
5. **Replies**: draft answers to people who replied, and match unknown messages to prospects.
6. **Performance**: funnel, reply rates by platform, email health, and a 0 to 100 score for every conversation.

Team members: create their login in Supabase (Authentication > Users), then add their email under **Settings > Team**. Every approval and send is logged with who did it.

## Security
- Only people on the team list can use the API, and their email must be confirmed in Supabase. Row Level Security is on with no public policies, so the public anon key cannot read your data.
- The page's Content Security Policy blocks inline scripts, and all prospect text is shown as plain text, so malicious text scraped from the web cannot run in your browser.
- Webhooks check a signature or a secret. Background jobs need `CRON_SECRET`.
- Fetching websites refuses internal addresses.
- Prospects' names, notes and email addresses are personal data. Keep the repo private, limit who joins the team, and delete people who ask. Rules differ by country (UK/EU GDPR and PECR, CAN-SPAM, CASL, Australia's Spam Act, Nigeria's NDPA). This is general information, not legal advice.

## What has been tested, and what has not
Tested here with a real Postgres engine (PGlite) running `supabase/schema.sql`, a fake Gemini and local pages: **69 backend checks and 26 dashboard checks** (the dashboard script runs in a simulated browser against the real API). They cover import, IDs, the whole pipeline, verification of discovered leads, Brevo events, the email pause, scoring, roles, webhooks, jobs, Excel export and script injection. Run them with `npm test`.

**Not tested** (I could not reach these from here): a real Supabase project and sign-in, a real Netlify deploy, live Gemini (search grounding and function calling), SMTP, Brevo, Meta webhooks, and IMAP. Expect to fix small things on first deploy. Do a trial with 2 or 3 prospects first, and send your first emails to yourself.

## Files
```
public/            dashboard (index.html, app.js, styles.css)
netlify/functions/ api, jobs-background, daily-schedule, mail-schedule, meta-webhook, brevo-webhook
src/               pipeline rules, agent, discovery, research, metrics, email, webhooks, database layer
supabase/schema.sql   tables, ID counter, row level security
scripts/import-xlsx.ts   one-off import from the Excel tracker
test/              backend and dashboard tests
```

## Troubleshooting
- **"Please sign in" loops**: the email is not in `members`, or the user is not confirmed.
- **Background job never starts**: check `SITE_URL` and `CRON_SECRET`.
- **Job says "Timed out"**: Netlify stops background work at 15 minutes; run a smaller batch.
- **Database errors**: use the Transaction pooler string (port 6543), not the direct connection.
- **Email refuses to send**: the message names the cause (missing SMTP, missing address, daily cap, paused after a complaint or bounces).
