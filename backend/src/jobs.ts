import type { Sheets } from "./routes/settings.ts";
import { endWaits, type Deps } from "./services/conversation.ts";
import { runSheetRows } from "./services/sheets.ts";
import { retryCalls } from "./services/webhooks.ts";

/** Repeats each background job, one round after the other. Returns a function that stops them. */
export function startJobs(deps: Deps, sheets: Sheets): () => void {
  const timers = new Set<NodeJS.Timeout>();
  let stopped = false;
  const every = (seconds: number, name: string, job: () => Promise<void>) => {
    const round = async () => {
      try { await job(); } catch (e) { console.error(`job "${name}"`, e); }
      if (stopped) return;
      const timer = setTimeout(() => { timers.delete(timer); void round(); }, seconds * 1000);
      timers.add(timer);
    };
    void round();
  };
  every(10, "questions without a reply", () => endWaits(deps));
  every(30, "unfinished webhook calls", () => retryCalls(deps));
  if (sheets) every(3, "Google Sheet rows", () => runSheetRows(sheets.client));
  return () => { stopped = true; timers.forEach(clearTimeout); };
}
