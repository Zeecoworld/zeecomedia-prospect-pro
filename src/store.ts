import type { Db } from "./db.js";

export type DraftKind = "first" | "followup1" | "followup2" | "followup3" | "warm";

export interface Draft {
  id: string; // prospect id
  kind: DraftKind;
  channel: string;
  subject?: string;
  message: string;
  factsUsed: string[];
  needsHuman: string[];
  context?: string;
  approved: boolean;
  approvedAt?: string;
  approvedBy?: string;
  createdAt: string;
}

export interface OutboxRecord {
  id: string;
  kind: DraftKind;
  channel: string;
  to?: string;
  subject?: string;
  message: string;
  method: "email" | "assisted";
  provider?: "smtp" | "brevo";
  messageId?: string;
  sentBy?: string;
  sentAt: string;
}

export type EmailEventName = "accepted" | "delivered" | "opened" | "proxy_open" | "clicked" | "hard_bounce" | "soft_bounce" | "blocked" | "spam" | "unsubscribed" | "seen_manual" | "reply";
export interface EmailEvent { ts: string; id?: string; messageId?: string; email?: string; event: EmailEventName; source: "brevo" | "manual" | "mailbox" }

export interface InboundMessage {
  id: string; platform: string; senderId: string; text: string; receivedAt: string;
  classification: string; prospectId?: string; handled: boolean;
}

export interface Job {
  id: number; task: string; params: Record<string, unknown>; status: "queued" | "running" | "done" | "failed";
  result?: unknown; error?: string; createdBy?: string; createdAt: string; startedAt?: string; finishedAt?: string;
}

const j = (v: unknown) => JSON.stringify(v ?? null);
/** The Postgres driver can hand jsonb back (or store it) as a JSON string. Unwrap that so objects and arrays always come out as objects and arrays. */
const unj = <T>(v: T): T => {
  let x: unknown = v;
  for (let i = 0; i < 3 && typeof x === "string"; i++) {
    try { const p = JSON.parse(x); if (p !== null && typeof p === "object") x = p; else break; } catch { break; }
  }
  return x as T;
};

type DraftRow = { prospect_id: string; kind: DraftKind; channel: string; subject: string | null; message: string; facts_used: string[]; needs_human: string[]; context: string | null; approved: boolean; approved_at: string | null; approved_by: string | null; created_at: string };
const toDraft = (r: DraftRow): Draft => ({
  id: r.prospect_id, kind: r.kind, channel: r.channel, subject: r.subject ?? undefined, message: r.message,
  factsUsed: unj(r.facts_used) ?? [], needsHuman: unj(r.needs_human) ?? [], context: r.context ?? undefined, approved: r.approved,
  approvedAt: r.approved_at ?? undefined, approvedBy: r.approved_by ?? undefined, createdAt: r.created_at,
});

export function makeStore(db: Db) {
  const drafts = {
    async all(): Promise<Draft[]> { return (await db.query<DraftRow>(`select * from drafts order by created_at`)).map(toDraft); },
    async get(id: string): Promise<Draft | undefined> { const r = (await db.query<DraftRow>(`select * from drafts where prospect_id = $1`, [id]))[0]; return r ? toDraft(r) : undefined; },
    async put(d: Draft): Promise<void> {
      await db.query(
        `insert into drafts (prospect_id, kind, channel, subject, message, facts_used, needs_human, context, approved, approved_at, approved_by)
         values ($1,$2,$3,$4,$5,$6::text::jsonb,$7::text::jsonb,$8,$9,$10,$11)
         on conflict (prospect_id) do update set kind=$2, channel=$3, subject=$4, message=$5, facts_used=$6::text::jsonb, needs_human=$7::text::jsonb, context=$8, approved=$9, approved_at=$10, approved_by=$11`,
        [d.id, d.kind, d.channel, d.subject ?? null, d.message, j(d.factsUsed), j(d.needsHuman), d.context ?? null, d.approved, d.approvedAt ?? null, d.approvedBy ?? null],
      );
    },
    async remove(id: string): Promise<void> { await db.query(`delete from drafts where prospect_id = $1`, [id]); },
  };

  const outbox = {
    async append(r: Omit<OutboxRecord, "sentAt"> & { sentAt?: string }): Promise<void> {
      await db.query(
        `insert into outbox (prospect_id, kind, channel, to_addr, subject, message, method, provider, message_id, sent_by, sent_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, coalesce($11::timestamptz, now()))`,
        [r.id, r.kind, r.channel, r.to ?? null, r.subject ?? null, r.message, r.method, r.provider ?? null, r.messageId ?? null, r.sentBy ?? null, r.sentAt ?? null],
      );
    },
    async last(id: string): Promise<OutboxRecord | undefined> {
      const r = (await db.query<Record<string, string>>(`select * from outbox where prospect_id = $1 order by sent_at desc, id desc limit 1`, [id]))[0];
      return r ? rowToOutbox(r) : undefined;
    },
    async emailsSentOn(isoDate: string): Promise<number> {
      return Number((await db.query<{ n: string }>(`select count(*) as n from outbox where method = 'email' and sent_at::date = $1::date`, [isoDate]))[0].n);
    },
    async recentEmails(limit = 50): Promise<OutboxRecord[]> {
      return (await db.query<Record<string, string>>(`select * from outbox where method = 'email' order by sent_at desc, id desc limit $1`, [limit])).map(rowToOutbox);
    },
    async byMessageId(messageId: string): Promise<OutboxRecord | undefined> {
      const clean = messageId.replace(/^<|>$/g, "");
      const r = (await db.query<Record<string, string>>(`select * from outbox where trim(both '<>' from message_id) = $1 limit 1`, [clean]))[0];
      return r ? rowToOutbox(r) : undefined;
    },
    async lastToAddress(email: string): Promise<OutboxRecord | undefined> {
      const r = (await db.query<Record<string, string>>(`select * from outbox where to_addr = $1 order by sent_at desc, id desc limit 1`, [email]))[0];
      return r ? rowToOutbox(r) : undefined;
    },
    async counts(): Promise<{ total: number; brevo: number }> {
      const r = (await db.query<{ total: string; brevo: string }>(`select count(*) as total, count(*) filter (where provider = 'brevo') as brevo from outbox where method = 'email'`))[0];
      return { total: Number(r.total), brevo: Number(r.brevo) };
    },
  };

  const events = {
    async append(e: Omit<EmailEvent, "ts"> & { ts?: string }): Promise<void> {
      await db.query(`insert into events (ts, prospect_id, message_id, email, event, source) values (coalesce($1::timestamptz, now()),$2,$3,$4,$5,$6)`,
        [e.ts ?? null, e.id ?? null, e.messageId ?? null, e.email ?? null, e.event, e.source]);
    },
    async all(): Promise<EmailEvent[]> {
      return (await db.query<Record<string, string>>(`select * from events order by ts desc limit 20000`)).map(rowToEvent);
    },
    async forProspect(id: string): Promise<EmailEvent[]> {
      return (await db.query<Record<string, string>>(`select * from events where prospect_id = $1 order by ts`, [id])).map(rowToEvent);
    },
  };

  const suppression = {
    async has(email: string): Promise<boolean> { return (await db.query(`select 1 from suppression where email = $1`, [email.toLowerCase()])).length > 0; },
    async add(email: string): Promise<void> { await db.query(`insert into suppression (email) values ($1) on conflict do nothing`, [email.toLowerCase()]); },
    async list(): Promise<string[]> { return (await db.query<{ email: string }>(`select email from suppression order by added_at desc`)).map((r) => r.email); },
  };

  const senders = {
    async get(senderId: string): Promise<string | undefined> { return (await db.query<{ prospect_id: string }>(`select prospect_id from senders where sender_id = $1`, [senderId]))[0]?.prospect_id; },
    async map(senderId: string, prospectId: string): Promise<void> {
      await db.query(`insert into senders (sender_id, prospect_id) values ($1,$2) on conflict (sender_id) do update set prospect_id = $2`, [senderId, prospectId]);
    },
  };

  const inbox = {
    async add(m: InboundMessage): Promise<void> {
      await db.query(`insert into inbox (id, platform, sender_id, text, classification, prospect_id, handled, received_at) values ($1,$2,$3,$4,$5,$6,$7,$8::timestamptz) on conflict (id) do nothing`,
        [m.id, m.platform, m.senderId, m.text, m.classification, m.prospectId ?? null, m.handled, m.receivedAt]);
    },
    async unhandled(): Promise<InboundMessage[]> {
      return (await db.query<Record<string, string | boolean>>(`select * from inbox where handled = false order by received_at desc limit 100`)).map(rowToInbound);
    },
    async markHandled(id: string, prospectId: string): Promise<void> { await db.query(`update inbox set handled = true, prospect_id = $2 where id = $1`, [id, prospectId]); },
    async get(id: string): Promise<InboundMessage | undefined> { const r = (await db.query<Record<string, string | boolean>>(`select * from inbox where id = $1`, [id]))[0]; return r ? rowToInbound(r) : undefined; },
  };

  const kv = {
    async get<T>(key: string): Promise<T | null> { const r = (await db.query<{ value: T }>(`select value from kv where key = $1`, [key]))[0]; return r ? unj(r.value) : null; },
    async set(key: string, value: unknown): Promise<void> { await db.query(`insert into kv (key, value) values ($1, $2::text::jsonb) on conflict (key) do update set value = $2::text::jsonb`, [key, j(value)]); },
    async del(key: string): Promise<void> { await db.query(`delete from kv where key = $1`, [key]); },
  };

  const pause = {
    get: () => kv.get<{ reason: string; at: string }>("pause"),
    set: (reason: string) => kv.set("pause", { reason, at: new Date().toISOString() }),
    clear: () => kv.del("pause"),
  };

  const settings = {
    async all(): Promise<Record<string, string>> {
      const o: Record<string, string> = {};
      for (const r of await db.query<{ key: string; value: string }>(`select key, value from settings`)) o[r.key] = r.value;
      return o;
    },
    async set(key: string, value: string): Promise<void> { await db.query(`insert into settings (key, value) values ($1,$2) on conflict (key) do update set value = $2`, [key, value]); },
  };

  const sentiment = {
    async get(id: string): Promise<{ hash: string; score: number; reason: string } | undefined> {
      return (await db.query<{ hash: string; score: number; reason: string }>(`select hash, score, reason from sentiment where prospect_id = $1`, [id]))[0];
    },
    async put(id: string, v: { hash: string; score: number; reason: string }): Promise<void> {
      await db.query(`insert into sentiment (prospect_id, hash, score, reason) values ($1,$2,$3,$4) on conflict (prospect_id) do update set hash=$2, score=$3, reason=$4`, [id, v.hash, v.score, v.reason]);
    },
    async all(): Promise<Record<string, { hash: string; score: number; reason: string }>> {
      const o: Record<string, { hash: string; score: number; reason: string }> = {};
      for (const r of await db.query<{ prospect_id: string; hash: string; score: number; reason: string }>(`select * from sentiment`)) o[r.prospect_id] = r;
      return o;
    },
  };

  const reports = {
    async put(day: string, markdown: string): Promise<void> { await db.query(`insert into reports (day, markdown) values ($1,$2) on conflict (day) do update set markdown = $2, created_at = now()`, [day, markdown]); },
    async latest(): Promise<{ day: string; markdown: string } | undefined> { return (await db.query<{ day: string; markdown: string }>(`select day, markdown from reports order by day desc limit 1`))[0]; },
  };

  const members = {
    async get(email: string): Promise<{ email: string; role: "admin" | "member" } | undefined> {
      return (await db.query<{ email: string; role: "admin" | "member" }>(`select email, role from members where lower(email) = lower($1)`, [email]))[0];
    },
    async list(): Promise<Array<{ email: string; role: string }>> { return db.query(`select email, role from members order by created_at`); },
    async add(email: string, role: "admin" | "member"): Promise<void> { await db.query(`insert into members (email, role) values (lower($1), $2) on conflict (email) do update set role = $2`, [email, role]); },
    async remove(email: string): Promise<void> { await db.query(`delete from members where lower(email) = lower($1)`, [email]); },
  };

  const activity = {
    async log(actor: string, action: string, prospectId?: string, detail = ""): Promise<void> {
      await db.query(`insert into activity (actor, action, prospect_id, detail) values ($1,$2,$3,$4)`, [actor, action, prospectId ?? null, detail.slice(0, 500)]);
    },
    async recent(limit = 40): Promise<Array<{ ts: string; actor: string; action: string; prospect_id: string | null; detail: string }>> {
      return db.query(`select ts, actor, action, prospect_id, detail from activity order by ts desc, id desc limit $1`, [limit]);
    },
  };

  const jobs = {
    async create(task: string, params: Record<string, unknown>, createdBy: string): Promise<number> {
      return Number((await db.query<{ id: string }>(`insert into jobs (task, params, created_by) values ($1,$2::text::jsonb,$3) returning id`, [task, j(params), createdBy]))[0].id);
    },
    async get(id: number): Promise<Job | undefined> {
      await db.query(`update jobs set status = 'failed', error = 'Timed out (the platform stops background work after 15 minutes)', finished_at = now() where status in ('queued','running') and created_at < now() - interval '20 minutes'`);
      const r = (await db.query<Record<string, unknown>>(`select * from jobs where id = $1`, [id]))[0];
      return r ? rowToJob(r) : undefined;
    },
    async recent(limit = 15): Promise<Job[]> { return (await db.query<Record<string, unknown>>(`select * from jobs order by id desc limit $1`, [limit])).map(rowToJob); },
    async running(task: string): Promise<boolean> {
      return (await db.query(`select 1 from jobs where task = $1 and status in ('queued','running') and created_at > now() - interval '20 minutes' limit 1`, [task])).length > 0;
    },
    async start(id: number): Promise<void> { await db.query(`update jobs set status = 'running', started_at = now() where id = $1`, [id]); },
    async finish(id: number, result: unknown): Promise<void> { await db.query(`update jobs set status = 'done', result = $2::text::jsonb, finished_at = now() where id = $1`, [id, j(result)]); },
    async fail(id: number, error: string): Promise<void> { await db.query(`update jobs set status = 'failed', error = $2, finished_at = now() where id = $1`, [id, error.slice(0, 500)]); },
  };

  return { drafts, outbox, events, suppression, senders, inbox, kv, pause, settings, sentiment, reports, members, activity, jobs };
}

export type Store = ReturnType<typeof makeStore>;

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? String(v) : "");

function rowToOutbox(r: Record<string, unknown>): OutboxRecord {
  return {
    id: String(r.prospect_id), kind: r.kind as DraftKind, channel: String(r.channel ?? ""), to: (r.to_addr as string) ?? undefined,
    subject: (r.subject as string) ?? undefined, message: String(r.message), method: r.method as "email" | "assisted",
    provider: (r.provider as "smtp" | "brevo") ?? undefined, messageId: (r.message_id as string) ?? undefined,
    sentBy: (r.sent_by as string) ?? undefined, sentAt: iso(r.sent_at),
  };
}
function rowToEvent(r: Record<string, unknown>): EmailEvent {
  return { ts: iso(r.ts), id: (r.prospect_id as string) ?? undefined, messageId: (r.message_id as string) ?? undefined, email: (r.email as string) ?? undefined, event: r.event as EmailEventName, source: r.source as EmailEvent["source"] };
}
function rowToInbound(r: Record<string, unknown>): InboundMessage {
  return { id: String(r.id), platform: String(r.platform), senderId: String(r.sender_id), text: String(r.text), classification: String(r.classification), prospectId: (r.prospect_id as string) ?? undefined, handled: Boolean(r.handled), receivedAt: iso(r.received_at) };
}
function rowToJob(r: Record<string, unknown>): Job {
  return {
    id: Number(r.id), task: String(r.task), params: unj(r.params as Record<string, unknown>) ?? {}, status: r.status as Job["status"],
    result: unj(r.result) ?? undefined, error: (r.error as string) ?? undefined, createdBy: (r.created_by as string) ?? undefined,
    createdAt: iso(r.created_at), startedAt: iso(r.started_at) || undefined, finishedAt: iso(r.finished_at) || undefined,
  };
}
