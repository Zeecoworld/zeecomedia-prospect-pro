import ExcelJS from "exceljs";
import type { Db } from "./db.js";
import { COL, PLATFORMS, type Key } from "./repo.js";

const HEADERS: Record<string, Key> = {
  "Prospect ID": "id", "Full Name": "name", "Business or Company Name": "company", "Social Media Platform": "platform", "Profile URL": "profile",
  "Business Website": "website", "Other Professional Profile": "other", Country: "country", Industry: "industry", "Job Title or Business Role": "role",
  "Business Description": "desc", "Main Content Topics": "topics", "Audience or Follower Count (If Available)": "followers",
  "Evidence of Business Activity": "evidence", "Relevant Post or Business Activity": "post", "Evidence Source URL": "evurl",
  "Potential Zeecomedia Service": "service", "Identified Opportunity": "opp", "Buying Intent Signals": "intent",
  "Potential Business Problem to Investigate": "problem", "Research Date": "researchDate", "Research Status": "researchStatus",
  "Research Notes": "notes", "Personalised Outreach Angle": "angle", "Outreach Channel": "channel", "Pitch Status": "pitch",
  "Date First Contacted": "first", "Follow-Up 1 Date": "fu1d", "Follow-Up 1 Status": "fu1s", "Follow-Up 2 Date": "fu2d", "Follow-Up 2 Status": "fu2s",
  "Follow-Up 3 Date": "fu3d", "Follow-Up 3 Status": "fu3s", "Response Status": "response", "Last Contact Date": "last", "Next Action": "next",
  "Next Action Date": "nextDate", "Proposed Service or Package": "proposed", "Proposed Price and Currency": "price", "Budget Discussed": "budget",
  "Conversation Notes": "convo", "Final Outcome": "outcome",
};

function text(v: ExcelJS.CellValue): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === "object") {
    const o = v as unknown as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
    if (Array.isArray(o.richText)) return (o.richText as Array<{ text: string }>).map((r) => r.text).join("");
    if (typeof o.hyperlink === "string") return o.hyperlink;
    if ("result" in o) return text(o.result as ExcelJS.CellValue);
  }
  return String(v).trim();
}

/** Imports the five prospect sheets of the original tracker (header row 3 or row 1). Existing IDs are left untouched. */
export async function importWorkbook(db: Db, filePath: string): Promise<{ imported: number; skipped: number }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  let imported = 0, skipped = 0;
  for (const ws of wb.worksheets.filter((w) => /Prospects$/i.test(w.name))) {
    let headerRow = 0;
    for (const r of [3, 1]) if (text(ws.getRow(r).getCell(1).value) === "Prospect ID") { headerRow = r; break; }
    if (!headerRow) continue;
    const cols = new Map<number, Key>();
    ws.getRow(headerRow).eachCell((cell, c) => { const k = HEADERS[text(cell.value)]; if (k) cols.set(c, k); });
    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const rec: Partial<Record<Key, string>> = {};
      for (const [c, k] of cols) rec[k] = text(ws.getRow(r).getCell(c).value);
      if (!rec.id) continue;
      const keys = (Object.keys(rec) as Key[]).filter((k) => rec[k]);
      const res = await db.query(`insert into prospects (${keys.map((k) => COL[k]).join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) on conflict (id) do nothing returning id`, keys.map((k) => rec[k]!));
      if (res.length) imported++; else skipped++;
    }
  }
  for (const { prefix } of Object.values(PLATFORMS)) {
    await db.query(
      `insert into counters (prefix, n) select $1, coalesce(max(substring(id from '^' || $1 || '-(\\d+)$')::int), 0) from prospects where id like $1 || '-%'
       on conflict (prefix) do update set n = greatest(counters.n, excluded.n)`, [prefix]);
  }
  return { imported, skipped };
}
