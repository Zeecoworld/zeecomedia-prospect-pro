import { applySettings, parseTargets, type Targets } from "./config.js";
import { getDb, type Db } from "./db.js";
import { Workspace } from "./repo.js";
import { makeStore, type Store } from "./store.js";

export interface Ctx { db: Db; ws: Workspace; store: Store; actor: string; targets: Targets }

/** Builds the per-request context and loads saved Settings over the environment defaults. */
export async function createCtx(actor: string, db: Db = getDb()): Promise<Ctx> {
  const store = makeStore(db);
  const settings = await store.settings.all();
  applySettings(settings);
  return { db, ws: new Workspace(db), store, actor, targets: parseTargets(settings.targets) };
}

export const todayIso = (): string => new Date().toISOString().slice(0, 10);
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const hasPlaceholder = (text: string): boolean => /\[[^\]\n]{2,}\]/.test(text);
export const wordCount = (text: string): number => text.trim().split(/\s+/).filter(Boolean).length;
