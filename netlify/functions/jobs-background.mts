import { cfg } from "../../src/config.js";
import { createCtx } from "../../src/ctx.js";
import { runTask, TASKS, type Task } from "../../src/jobs.js";
import { makeStore } from "../../src/store.js";
import { getDb } from "../../src/db.js";
import { validSecret } from "../../src/webhooks.js";

/**
 * Background function (the "-background" in the file name makes Netlify run it for up to 15 minutes and
 * answer 202 immediately). It runs the long tasks: daily agent run, discovery, research, drafting, mailbox check, batch email.
 */
export default async (req: Request): Promise<Response> => {
  if (!validSecret(req.headers.get("x-job-secret"), cfg.cronSecret)) return new Response("Unauthorized", { status: 401 });
  const { jobId } = (await req.json().catch(() => ({}))) as { jobId?: number };
  if (!jobId) return new Response("Missing jobId", { status: 400 });
  const db = getDb();
  const jobs = makeStore(db).jobs;
  const job = await jobs.get(jobId);
  if (!job || job.status !== "queued" || !(TASKS as readonly string[]).includes(job.task)) return new Response("Nothing to do", { status: 200 });
  await jobs.start(jobId);
  const deadline = Date.now() + 14 * 60 * 1000;
  try {
    const ctx = await createCtx(job.createdBy ?? "system", db);
    await jobs.finish(jobId, await runTask(ctx, job.task as Task, job.params, deadline));
  } catch (e) {
    console.error("job failed", job.task, e);
    await jobs.fail(jobId, (e as Error).message);
  }
  return new Response("done", { status: 200 });
};
