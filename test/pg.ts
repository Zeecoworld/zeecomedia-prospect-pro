import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import type { Db } from "../src/db.js";

/** In-process Postgres for tests, loaded with the real supabase/schema.sql. */
export async function testDb(): Promise<Db> {
  const pg = new PGlite();
  await pg.exec(fs.readFileSync(path.resolve("supabase/schema.sql"), "utf8"));
  return { async query<T>(text: string, params: unknown[] = []): Promise<T[]> { return (await pg.query<T>(text, params)).rows; } };
}
