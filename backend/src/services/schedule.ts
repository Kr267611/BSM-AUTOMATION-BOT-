/** Starts the workflows that run by the clock. */
import { timeText } from "../engine/dates.ts";
import { Workflow, WorkflowRun } from "../models.ts";
import type { Deps } from "./conversation.ts";
import { addRuns } from "./runs.ts";
import { nextStart } from "./workflows.ts";

/** A start that is later than this is left out: nobody wants the morning's reminders at night. */
export const LATE_MS = 2 * 3600_000;

export async function startOnTime({ now }: Pick<Deps, "now">) {
  const at = now();
  for (const { _id, flow, nextAt } of await Workflow.find({ on: "time", active: true, nextAt: { $lte: at } }).select("flow nextAt").lean()) {
    // Moving the next start ahead claims this one, so that it never starts twice.
    const { modifiedCount } = await Workflow.updateOne({ _id, nextAt }, { nextAt: nextStart(flow, at) }, { timestamps: false });
    if (!modifiedCount) continue;
    if (at.getTime() - nextAt!.getTime() <= LATE_MS) await addRuns(_id, [{ data: {} }]);
    else await WorkflowRun.create({ workflowId: _id, status: "failed", endedAt: at, error: `The server was not running at ${timeText(nextAt!)}, so this start was left out` });
  }
}
