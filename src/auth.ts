import { cfg } from "./config.js";
import type { Db } from "./db.js";
import { makeStore } from "./store.js";

export interface Member { email: string; role: "admin" | "member" }

/**
 * Checks the Supabase access token with Supabase itself, then checks the email is on the members list.
 * The email must be confirmed, so nobody can get in by signing up with someone else's address.
 */
export async function authenticate(req: Request, db: Db): Promise<Member | null> {
  const token = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!token || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  const res = await fetch(`${cfg.supabaseUrl}/auth/v1/user`, { headers: { authorization: `Bearer ${token}`, apikey: cfg.supabaseAnonKey }, signal: AbortSignal.timeout(8000) }).catch(() => null);
  if (!res?.ok) return null;
  const user = (await res.json().catch(() => null)) as { email?: string; email_confirmed_at?: string | null } | null;
  if (!user?.email || !user.email_confirmed_at) return null;
  return (await makeStore(db).members.get(user.email)) ?? null;
}
