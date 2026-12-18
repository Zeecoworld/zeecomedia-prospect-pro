import postgres from "postgres";

/** Minimal SQL interface so the same code runs on Supabase (postgres.js) and in tests (PGlite). */
export interface Db {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
}

let shared: Db | null = null;

export function setDb(db: Db | null): void {
  shared = db;
}

/**
 * Splits a postgres:// connection string without requiring the password to be URL-encoded.
 * The password is everything between the first ":" after the user and the LAST "@", so symbols
 * such as @ # $ / ? in the password no longer break parsing.
 */
export function parseDbUrl(raw: string) {
  // Tolerate pasted extras: "SUPABASE_DB_URL=...", "psql ...", quotes, stray whitespace, and a missing "/postgres" database name.
  const s = raw.trim().replace(/^(?:SUPABASE_DB_URL\s*=\s*|psql\s+)/i, "").trim().replace(/^["']+|["']+$/g, "").trim();
  const m = s.match(/^postgres(?:ql)?:\/\/([^:]+):(.*)@([^@/?#]+?)(?::(\d+))?(?:\/([^?]*))?(?:\?.*)?$/s);
  if (!m) throw new Error("SUPABASE_DB_URL is not a valid connection string. Expected postgresql://USER:PASSWORD@HOST:6543/postgres (use the Transaction pooler string from Supabase > Connect).");
  const [, user, password, host, port, database] = m;
  let pw = password;
  try { if (/%[0-9a-f]{2}/i.test(password)) pw = decodeURIComponent(password); } catch { /* keep as typed */ }
  return { user: decodeURIComponent(user), password: pw, host, port: port ? Number(port) : 5432, database: database || "postgres" };
}

/** Connects to Supabase Postgres. Use the "Transaction pooler" connection string (port 6543) in SUPABASE_DB_URL. */
export function getDb(): Db {
  if (shared) return shared;
  const env = process.env;
  let o: ReturnType<typeof parseDbUrl>;
  if (env.SUPABASE_DB_HOST && env.SUPABASE_DB_PASSWORD) {
    // Separate variables: avoids URL-encoding problems with symbols in the password.
    const ref = (env.SUPABASE_URL ?? "").match(/^https?:\/\/([a-z0-9]+)\.supabase\.co/i)?.[1];
    const user = (env.SUPABASE_DB_USER || (ref ? `postgres.${ref}` : "postgres")).trim();
    o = { user, password: env.SUPABASE_DB_PASSWORD, host: env.SUPABASE_DB_HOST.trim(), port: Number(env.SUPABASE_DB_PORT) || 6543, database: (env.SUPABASE_DB_NAME || "postgres").trim() };
  } else {
    const url = env.SUPABASE_DB_URL;
    if (!url) throw new Error("SUPABASE_DB_URL is not set (Netlify > Site configuration > Environment variables)");
    o = parseDbUrl(url);
    // The Supabase pooler needs the user as "postgres.<project-ref>". People often paste plain "postgres", which fails with "Tenant or user not found".
    const ref = (env.SUPABASE_URL ?? "").match(/^https?:\/\/([a-z0-9]+)\.supabase\.co/i)?.[1];
    if (/\.pooler\.supabase\.com$/i.test(o.host) && ref && !o.user.includes(".")) o.user = `${o.user}.${ref}`;
  }
  if (/^db\.[a-z0-9]+\.supabase\.co$/i.test(o.host)) console.warn("SUPABASE_DB_URL uses the direct host (db.*.supabase.co), which Netlify cannot reach over IPv4. Use the Transaction pooler string (port 6543) instead.");
  const sql = postgres({ ...o, ssl: "require", max: 1, prepare: false, idle_timeout: 20, connect_timeout: 15 });
  shared = {
    async query<T>(text: string, params: unknown[] = []): Promise<T[]> {
      return (await sql.unsafe(text, params as never[])) as unknown as T[];
    },
  };
  return shared;
}