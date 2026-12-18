-- Zeecomedia outreach: run this once in Supabase (SQL Editor > New query > paste > Run).
-- All access goes through Netlify Functions using the database connection string, which bypasses RLS.
-- RLS is switched on with NO policies, so the public anon key can never read or write these tables.

create table if not exists members (
  email text primary key,
  role text not null default 'member' check (role in ('admin', 'member')),
  created_at timestamptz not null default now()
);

create table if not exists counters (prefix text primary key, n integer not null default 0);

create or replace function next_prospect_id(p text) returns text
language plpgsql as $$
declare v integer;
begin
  insert into counters (prefix, n) values (p, 1)
  on conflict (prefix) do update set n = counters.n + 1
  returning n into v;
  return p || '-' || lpad(v::text, 3, '0');
end $$;

create table if not exists prospects (
  id text primary key,
  platform text not null default '',
  name text not null default '',
  company text not null default '',
  profile_url text not null default '',
  website text not null default '',
  other_profile text not null default '',
  country text not null default '',
  industry text not null default '',
  role text not null default '',
  description text not null default '',
  topics text not null default '',
  followers text not null default '',
  evidence text not null default '',
  relevant_post text not null default '',
  evidence_url text not null default '',
  services text not null default '',
  opportunity text not null default '',
  intent text not null default '',
  problem text not null default '',
  research_date text not null default '',
  research_status text not null default 'Not Started',
  notes text not null default '',
  angle text not null default '',
  channel text not null default '',
  pitch_status text not null default 'Not Started',
  first_contacted text not null default '',
  fu1_date text not null default '',
  fu1_status text not null default '',
  fu2_date text not null default '',
  fu2_status text not null default '',
  fu3_date text not null default '',
  fu3_status text not null default '',
  response_status text not null default '',
  last_contact text not null default '',
  next_action text not null default '',
  next_action_date text not null default '',
  proposed_service text not null default '',
  proposed_price text not null default '',
  budget_discussed text not null default '',
  conversation_notes text not null default '',
  final_outcome text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists prospects_research_idx on prospects (research_status);
create index if not exists prospects_pitch_idx on prospects (pitch_status);
create index if not exists prospects_platform_idx on prospects (platform);

create table if not exists drafts (
  prospect_id text primary key references prospects (id) on delete cascade,
  kind text not null,
  channel text not null default '',
  subject text,
  message text not null,
  facts_used jsonb not null default '[]',
  needs_human jsonb not null default '[]',
  context text,
  approved boolean not null default false,
  approved_at timestamptz,
  approved_by text,
  created_at timestamptz not null default now()
);

create table if not exists outbox (
  id bigserial primary key,
  prospect_id text not null,
  kind text not null,
  channel text not null default '',
  to_addr text,
  subject text,
  message text not null,
  method text not null check (method in ('email', 'assisted')),
  provider text,
  message_id text,
  sent_by text,
  sent_at timestamptz not null default now()
);
create index if not exists outbox_prospect_idx on outbox (prospect_id);
create index if not exists outbox_sent_idx on outbox (sent_at);

create table if not exists events (
  id bigserial primary key,
  ts timestamptz not null default now(),
  prospect_id text,
  message_id text,
  email text,
  event text not null,
  source text not null
);
create index if not exists events_prospect_idx on events (prospect_id);

create table if not exists inbox (
  id text primary key,
  platform text not null,
  sender_id text not null,
  text text not null,
  classification text not null default 'other',
  prospect_id text,
  handled boolean not null default false,
  received_at timestamptz not null default now()
);

create table if not exists senders (sender_id text primary key, prospect_id text not null);
create table if not exists suppression (email text primary key, added_at timestamptz not null default now());
create table if not exists settings (key text primary key, value text not null default '');
create table if not exists sentiment (prospect_id text primary key, hash text not null, score integer not null, reason text not null default '');
create table if not exists kv (key text primary key, value jsonb);
create table if not exists reports (day text primary key, markdown text not null, created_at timestamptz not null default now());

create table if not exists jobs (
  id bigserial primary key,
  task text not null,
  params jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
  result jsonb,
  error text,
  created_by text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);

create table if not exists activity (
  id bigserial primary key,
  ts timestamptz not null default now(),
  actor text not null,
  action text not null,
  prospect_id text,
  detail text not null default ''
);
create index if not exists activity_ts_idx on activity (ts desc);

alter table members enable row level security;
alter table counters enable row level security;
alter table prospects enable row level security;
alter table drafts enable row level security;
alter table outbox enable row level security;
alter table events enable row level security;
alter table inbox enable row level security;
alter table senders enable row level security;
alter table suppression enable row level security;
alter table settings enable row level security;
alter table sentiment enable row level security;
alter table kv enable row level security;
alter table reports enable row level security;
alter table jobs enable row level security;
alter table activity enable row level security;

-- After running this file, add yourself as the first admin (replace the email):
--   insert into members (email, role) values ('you@example.com', 'admin');
