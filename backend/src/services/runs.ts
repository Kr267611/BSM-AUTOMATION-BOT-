/** Puts runs of workflows in line. workflowRuns.ts works them off. */
import type { Types } from "mongoose";
import type { HookEvent } from "../../../shared/api.ts";
import { Workflow, WorkflowRun, type WorkflowRunFields } from "../models.ts";

type NewRun = { data: Record<string, string>; contactId?: string | Types.ObjectId | null } & Partial<Pick<WorkflowRunFields, "vars" | "phone" | "boxId" | "from">>;

export async function addRuns(workflowId: Types.ObjectId, items: NewRun[]) {
  await WorkflowRun.insertMany(items.map((run) => ({ workflowId, vars: run.data, ...run })));
}

/** As `contactData` and `complaintData` give it. */
type EventData = { id?: string; contact?: { id: string } | null; text?: string; no?: string; status?: string; area?: string; machineNo?: string; category?: string; issue?: string };

/** Starts every workflow that waits for this event. */
export async function startOn(event: HookEvent, about: EventData) {
  const workflows = await Workflow.find({ on: event, active: true }).select("_id").lean();
  if (!workflows.length) return;
  const { text = "", no = "", status = "", area = "", machineNo = "", category = "", issue = "" } = about;
  const data: Record<string, string> = event.startsWith("complaint.") ? { complaintNo: no, status, area, machineNo, category, issue } : event === "message.received" ? { message: text } : {};
  const contactId = event.startsWith("contact.") ? about.id : about.contact?.id;
  for (const w of workflows) await addRuns(w._id, [{ data, contactId }]);
}
