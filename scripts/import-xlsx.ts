import { getDb } from "../src/db.js";
import { importWorkbook } from "../src/importxlsx.js";

const file = process.argv[2];
if (!file) { console.error("Usage: SUPABASE_DB_URL=... npm run import -- path/to/tracker.xlsx"); process.exit(1); }
const r = await importWorkbook(getDb(), file);
console.log(`Imported ${r.imported} prospect(s); ${r.skipped} already existed.`);
process.exit(0);
