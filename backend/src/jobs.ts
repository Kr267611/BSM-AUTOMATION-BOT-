import type { Sheets } from "./routes/settings.ts";
import { runCampaigns } from "./services/campaigns.ts";
import { endWaits, type Deps } from "./services/conversation.ts";
import { runHookCalls } from "./services/hooks.ts";
import { startOnTime } from "./services/schedule.ts";
import { runSheetRows } from "./services/sheets.ts";
import { checkPending } from "./services/templates.ts";
import { retryCalls } from "./services/webhooks.ts";
import { runWorkflows } from "./services/workflowRuns.ts";

/** Repeats each background job, one round after the other. Returns a function that stops them and waits for the rounds that are running. */
export function startJobs(deps: Deps, sheets: Sheets): () => Promise<unknown> {
  const timers = new Set<NodeJS.Timeout>();
  const running = new Set<Promise<void>>();
  let stopped = false;
  const every = (seconds: number, name: string, job: () => Promise<void>) => {
    const round = async () => {
      const work = job().catch((e: unknown) => console.error(`job "${name}"`, e));
      running.add(work);
      await work;
      running.delete(work);
      if (stopped) return;
      const timer = setTimeout(() => { timers.delete(timer); void round(); }, seconds * 1000);
      timers.add(timer);
    };
    void round();
  };
  every(10, "questions without a reply", () => endWaits(deps));
  every(30, "unfinished webhook calls", () => retryCalls(deps));
  every(5, "campaigns", () => runCampaigns(deps, () => stopped));
  every(15, "workflows that start by the clock", () => startOnTime(deps));
  every(3, "workflows", () => runWorkflows(deps, () => stopped));
  every(5, "calls to other apps", () => runHookCalls());
  every(300, "templates that wait for Meta", () => checkPending(deps.account));
  if (sheets) every(3, "Google Sheet rows", () => runSheetRows(sheets.client));
  return () => { stopped = true; timers.forEach(clearTimeout); return Promise.all(running); };
}
