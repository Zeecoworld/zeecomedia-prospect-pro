import { cfg } from "./config.js";
import { addDays } from "./ctx.js";
import type { Prospect } from "./repo.js";

export const SLOTS = [
  { n: 1, d: "fu1d", s: "fu1s" },
  { n: 2, d: "fu2d", s: "fu2s" },
  { n: 3, d: "fu3d", s: "fu3s" },
] as const;

const DONE = new Set(["Sent", "Replied", "Not Needed"]);
export const ENGAGED = new Set(["Positive", "Needs More Information", "Call Booked", "Not Interested"]);

export function isActive(p: Prospect): boolean {
  return p.pitch === "Sent" && !!p.first && !ENGAGED.has(p.response);
}

export function nextSlot(p: Prospect) {
  return SLOTS.find((s) => !DONE.has(p[s.s])) ?? null;
}

export function dueFollowUps(prospects: Prospect[], today: string): Array<{ prospect: Prospect; slot: (typeof SLOTS)[number] }> {
  const out: Array<{ prospect: Prospect; slot: (typeof SLOTS)[number] }> = [];
  for (const p of prospects) {
    if (!isActive(p)) continue;
    const slot = nextSlot(p);
    if (!slot) continue;
    const date = p[slot.d];
    if (date && date <= today) out.push({ prospect: p, slot });
  }
  return out;
}

/** Prospects that got all three follow-ups, then went a full cycle without a reply. */
export function staleProspects(prospects: Prospect[], today: string): Prospect[] {
  return prospects.filter(
    (p) => isActive(p) && !nextSlot(p) && p.last && addDays(p.last, cfg.nextFollowUpDays) <= today,
  );
}
