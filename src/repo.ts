import type { Db } from "./db.js";

/** App key -> database column. Only these columns can ever be written (prevents injection through field names). */
export const COL = {
  id: "id", platform: "platform", name: "name", company: "company", profile: "profile_url", website: "website", other: "other_profile",
  country: "country", industry: "industry", role: "role", desc: "description", topics: "topics", followers: "followers",
  evidence: "evidence", post: "relevant_post", evurl: "evidence_url", service: "services", opp: "opportunity", intent: "intent",
  problem: "problem", researchDate: "research_date", researchStatus: "research_status", notes: "notes", angle: "angle",
  channel: "channel", pitch: "pitch_status", first: "first_contacted", fu1d: "fu1_date", fu1s: "fu1_status", fu2d: "fu2_date",
  fu2s: "fu2_status", fu3d: "fu3_date", fu3s: "fu3_status", response: "response_status", last: "last_contact", next: "next_action",
  nextDate: "next_action_date", proposed: "proposed_service", price: "proposed_price", budget: "budget_discussed",
  convo: "conversation_notes", outcome: "final_outcome",
} as const;

export type Key = keyof typeof COL;
export type Prospect = Record<Key, string>;
export type Patch = Partial<Record<Key, string | null>>;

export const PLATFORMS = {
  linkedin: { prefix: "LI", label: "LinkedIn" },
  tiktok: { prefix: "TT", label: "TikTok" },
  x: { prefix: "X", label: "X" },
  facebook: { prefix: "FB", label: "Facebook" },
  instagram: { prefix: "IG", label: "Instagram" },
} as const;
export type PlatformKey = keyof typeof PLATFORMS;

const KEYS = Object.keys(COL) as Key[];
const SELECT = KEYS.map((k) => `${COL[k]} as "${k}"`).join(", ");

export class Workspace {
  constructor(readonly db: Db) {}

  async all(): Promise<Prospect[]> {
    return this.db.query<Prospect>(`select ${SELECT} from prospects order by created_at, id`);
  }

  async get(id: string): Promise<Prospect | undefined> {
    return (await this.db.query<Prospect>(`select ${SELECT} from prospects where lower(id) = lower($1)`, [id]))[0];
  }

  async set(id: string, patch: Patch): Promise<void> {
    const entries = (Object.entries(patch) as Array<[Key, string | null]>).filter(([k]) => k in COL && k !== "id");
    if (!entries.length) return;
    const sets = entries.map(([k], i) => `${COL[k]} = $${i + 2}`);
    const res = await this.db.query(`update prospects set ${sets.join(", ")}, updated_at = now() where id = $1 returning id`, [id, ...entries.map(([, v]) => v ?? "")]);
    if (!res.length) throw new Error(`Prospect ${id} not found`);
  }

  /** Inserts a prospect and returns its new ID (for example IG-026). */
  async add(platform: PlatformKey, data: Patch): Promise<string> {
    const info = PLATFORMS[platform];
    const id = (await this.db.query<{ id: string }>(`select next_prospect_id($1) as id`, [info.prefix]))[0].id;
    const entries = (Object.entries(data) as Array<[Key, string | null]>).filter(([k, v]) => k in COL && k !== "id" && k !== "platform" && v);
    const cols = ["id", "platform", ...entries.map(([k]) => COL[k])];
    const vals = [id, info.label, ...entries.map(([, v]) => v as string)];
    await this.db.query(`insert into prospects (${cols.join(", ")}) values (${vals.map((_, i) => `$${i + 1}`).join(", ")})`, vals);
    return id;
  }
}
