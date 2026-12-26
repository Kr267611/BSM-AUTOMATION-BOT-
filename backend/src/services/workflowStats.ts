import type { RunPage, WorkflowStats } from "../../../shared/api.ts";
import { Message, Workflow, WorkflowRun } from "../models.ts";
import { midnight, perDay } from "./days.ts";

const count = (condition: object) => ({ $sum: { $cond: [condition, 1, 0] } });

/** What the workflows did in the last `days` days. */
export async function workflowStats(days: number): Promise<WorkflowStats> {
  const at = { $gte: midnight(days - 1) };
  const [runs, messages, perDays, workflows] = await Promise.all([
    WorkflowRun.aggregate<{ _id: unknown; runs: number; failed: number }>([{ $match: { at } }, { $group: { _id: "$workflowId", runs: { $sum: 1 }, failed: count({ $eq: ["$status", "failed"] }) } }]),
    Message.aggregate<{ _id: unknown; sent: number; delivered: number; read: number }>([
      { $match: { workflowId: { $type: "objectId" }, kind: "template", at } },
      { $group: { _id: "$workflowId", sent: count({ $in: ["$status", ["sent", "delivered", "read"]] }), delivered: count({ $in: ["$status", ["delivered", "read"]] }), read: count({ $eq: ["$status", "read"] }) } },
    ]),
    perDay(WorkflowRun, days, "at", {}),
    Workflow.find().select("name active").sort({ updatedAt: -1 }).lean(),
  ]);
  const known = new Map(workflows.map((w) => [String(w._id), w]));
  const ranBy = new Map(runs.map((r) => [String(r._id), r]));
  const sentBy = new Map(messages.map((m) => [String(m._id), m]));
  const ids = [...new Set([...known.keys(), ...ranBy.keys()])];
  const sum = (key: "sent" | "delivered" | "read") => messages.reduce((n, m) => n + m[key], 0);
  return {
    runs: runs.reduce((n, r) => n + r.runs, 0), failed: runs.reduce((n, r) => n + r.failed, 0), messages: { sent: sum("sent"), delivered: sum("delivered"), read: sum("read") }, days: perDays,
    workflows: ids.map((id) => ({
      id, name: known.get(id)?.name ?? "Deleted workflow", active: known.get(id)?.active ?? null, runs: ranBy.get(id)?.runs ?? 0, failed: ranBy.get(id)?.failed ?? 0, sent: sentBy.get(id)?.sent ?? 0,
    })).sort((a, b) => b.runs - a.runs),
  };
}

const PAGE = 30;
type Populated = { contactId: { _id: unknown; name: string; phone: string | null } | null; workflowId: { _id: unknown; name: string } | null };

export async function runPage(filter: object, page: number): Promise<RunPage> {
  const found = await WorkflowRun.find(filter).sort({ at: -1, _id: -1 }).skip(page * PAGE).limit(PAGE + 1).populate<Populated>([{ path: "contactId", select: "name phone" }, { path: "workflowId", select: "name" }]).lean();
  return {
    more: found.length > PAGE,
    items: found.slice(0, PAGE).map((r) => ({
      id: String(r._id), workflow: { id: String(r.workflowId?._id ?? ""), name: r.workflowId?.name ?? "Deleted workflow" },
      contact: r.contactId && { id: String(r.contactId._id), name: r.contactId.name, phone: r.contactId.phone ?? null },
      status: r.status, error: r.error, data: r.data, steps: r.steps, at: r.at.toISOString(), nextTryAt: r.status === "waiting" && r.steps.length ? r.nextTryAt.toISOString() : null,
    })),
  };
}
