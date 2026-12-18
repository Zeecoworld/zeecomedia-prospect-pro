import type { Config } from "@netlify/functions";
import { cfg } from "../../src/config.js";
import { createCtx } from "../../src/ctx.js";
import { handleBrevoPayload, validSecret } from "../../src/webhooks.js";

/** Brevo transactional webhook. Give Brevo the URL  https://YOUR-SITE/webhooks/brevo?token=BREVO_WEBHOOK_SECRET */
export default async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const url = new URL(req.url);
  const provided = url.searchParams.get("token") ?? req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!validSecret(provided, cfg.brevo.webhookSecret)) return new Response("Unauthorized", { status: 401 });
  try {
    const body = (await req.json()) as unknown;
    await handleBrevoPayload(await createCtx("brevo-webhook"), (Array.isArray(body) ? body : [body]) as Array<Record<string, unknown>>);
  } catch (e) {
    console.error("brevo webhook failed", e);
  }
  return new Response("ok", { status: 200 });
};

export const config: Config = { path: "/webhooks/brevo" };
