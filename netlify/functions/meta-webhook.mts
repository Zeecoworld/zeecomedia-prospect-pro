import type { Config } from "@netlify/functions";
import { cfg } from "../../src/config.js";
import { createCtx } from "../../src/ctx.js";
import { handleMetaPayload, validMetaSignature, validSecret, type MetaBody } from "../../src/webhooks.js";

/** Instagram and Facebook message webhook (replies from people you contacted). Set the URL in your Meta app. */
export default async (req: Request): Promise<Response> => {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const ok = url.searchParams.get("hub.mode") === "subscribe" && validSecret(url.searchParams.get("hub.verify_token"), cfg.meta.verifyToken);
    return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("Forbidden", { status: 403 });
  }
  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });
  const raw = await req.text();
  if (!validMetaSignature(raw, req.headers.get("x-hub-signature-256"))) return new Response("Unauthorized", { status: 401 });
  try {
    await handleMetaPayload(await createCtx("meta-webhook"), JSON.parse(raw) as MetaBody);
  } catch (e) {
    console.error("meta webhook failed", e);
  }
  return new Response("ok", { status: 200 });
};

export const config: Config = { path: "/webhooks/meta" };
