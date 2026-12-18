import type { Config } from "@netlify/functions";
import { defaultTrigger } from "../../src/api.js";
import { getDb } from "../../src/db.js";
import { mailboxConfigured } from "../../src/mailbox.js";
import { makeStore } from "../../src/store.js";

/** Every 6 hours: look for email replies and bounces (only if IMAP is configured). */
export default async (): Promise<void> => {
  if (!mailboxConfigured()) return;
  const store = makeStore(getDb());
  if (await store.jobs.running("mail")) return;
  await defaultTrigger(await store.jobs.create("mail", {}, "scheduler"));
};

export const config: Config = { schedule: "0 */6 * * *" };
