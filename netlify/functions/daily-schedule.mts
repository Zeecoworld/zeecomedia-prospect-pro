import type { Config } from "@netlify/functions";
import { defaultTrigger } from "../../src/api.js";
import { todayIso } from "../../src/ctx.js";
import { getDb } from "../../src/db.js";
import { makeStore } from "../../src/store.js";

/** Runs every day at 06:00 UTC and starts the agent as a background job (scheduled functions themselves stop after about 30 seconds). */
export default async (): Promise<void> => {
  const store = makeStore(getDb());
  const last = await store.kv.get<{ day: string }>("last_run");
  if (last?.day === todayIso() || (await store.jobs.running("daily"))) return;
  const id = await store.jobs.create("daily", {}, "scheduler");
  await defaultTrigger(id);
};

export const config: Config = { schedule: "0 6 * * *" };
