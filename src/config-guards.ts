import { cfg } from "./config.js";
export { cfg };

/** Throws a clear error when Gemini is needed but not configured (tests set GEMINI_FAKE=1). */
export function requireLlm(): void {
  if (process.env.GEMINI_FAKE !== "1" && !cfg.geminiApiKey) throw new Error("GEMINI_API_KEY is not set (Netlify environment variables)");
}
