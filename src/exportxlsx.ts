import ExcelJS from "exceljs";
import type { Prospect } from "./repo.js";

const COLUMNS: Array<[string, (p: Prospect) => string]> = [
  ["Prospect ID", (p) => p.id], ["Full Name", (p) => p.name], ["Business or Company Name", (p) => p.company], ["Social Media Platform", (p) => p.platform],
  ["Profile URL", (p) => p.profile], ["Business Website", (p) => p.website], ["Other Professional Profile", (p) => p.other], ["Country", (p) => p.country],
  ["Industry", (p) => p.industry], ["Job Title or Business Role", (p) => p.role], ["Business Description", (p) => p.desc], ["Main Content Topics", (p) => p.topics],
  ["Audience or Follower Count (If Available)", (p) => p.followers], ["Evidence of Business Activity", (p) => p.evidence], ["Relevant Post or Business Activity", (p) => p.post],
  ["Evidence Source URL", (p) => p.evurl], ["Potential Zeecomedia Service", (p) => p.service], ["Identified Opportunity", (p) => p.opp],
  ["Why This Prospect Is Worth Contacting", () => ""], ["Buying Intent Signals", (p) => p.intent], ["Potential Business Problem to Investigate", (p) => p.problem],
  ["Research Date", (p) => p.researchDate], ["Research Status", (p) => p.researchStatus], ["Research Notes", (p) => p.notes], ["Personalised Outreach Angle", (p) => p.angle],
  ["Outreach Channel", (p) => p.channel], ["Pitch Status", (p) => p.pitch], ["Date First Contacted", (p) => p.first], ["Follow-Up 1 Date", (p) => p.fu1d],
  ["Follow-Up 1 Status", (p) => p.fu1s], ["Follow-Up 2 Date", (p) => p.fu2d], ["Follow-Up 2 Status", (p) => p.fu2s], ["Follow-Up 3 Date", (p) => p.fu3d],
  ["Follow-Up 3 Status", (p) => p.fu3s], ["Response Status", (p) => p.response], ["Last Contact Date", (p) => p.last], ["Next Action", (p) => p.next],
  ["Next Action Date", (p) => p.nextDate], ["Proposed Service or Package", (p) => p.proposed], ["Proposed Price and Currency", (p) => p.price],
  ["Budget Discussed", (p) => p.budget], ["Conversation Notes", (p) => p.convo], ["Final Outcome", (p) => p.outcome],
];

const SHEETS = ["LinkedIn", "TikTok", "X", "Facebook", "Instagram"];

/** Builds a Google Sheets friendly workbook (same 43 columns as the original tracker) from the database. */
export async function exportWorkbook(prospects: Prospect[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  for (const platform of SHEETS) {
    const ws = wb.addWorksheet(`${platform} Prospects`);
    ws.addRow(COLUMNS.map(([h]) => h));
    ws.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    ws.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF14233B" } };
    for (const p of prospects.filter((x) => x.platform === platform)) ws.addRow(COLUMNS.map(([, f]) => f(p)));
    ws.views = [{ state: "frozen", xSplit: 2, ySplit: 1 }];
    ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: COLUMNS.length } };
    COLUMNS.forEach((_, i) => { ws.getColumn(i + 1).width = i < 3 ? 22 : 30; ws.getColumn(i + 1).alignment = { wrapText: true, vertical: "top" }; });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
