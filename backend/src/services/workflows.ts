/** Workflows: something happens, and then boxes run one after the other. */
import type { WorkflowFull, WorkflowRow } from "../../../shared/api.ts";
import type { ConnectionName } from "../../../shared/connection.ts";
import type { SegmentName } from "../../../shared/contacts.ts";
import { newBoxData, validateFlow, type BoxData, type Flow, type TemplateInfo } from "../../../shared/flow.ts";
import { nextTime } from "../../../shared/schedule.ts";
import { HttpError } from "../http.ts";
import { Segment, Template, Workflow, WorkflowRun, type UserDoc, type WorkflowDoc, type WorkflowRunFields } from "../models.ts";
import { connectionNames } from "./connections.ts";
import { newSecret } from "./hooks.ts";
import { templateRow } from "./templates.ts";

export const triggerOf = (flow: Flow): BoxData["trigger"] => flow.boxes.find((b) => b.type === "trigger")?.data ?? newBoxData("trigger");
export function nextStart(flow: Flow, after: Date): Date | null {
  const { on, when } = triggerOf(flow);
  return on === "time" && when ? nextTime(when, after) : null;
}
/** What boxes can use: templates, connections and segments. */
type Usable = [TemplateInfo[], ConnectionName[], SegmentName[]];
const usable = (): Promise<Usable> => Promise.all([allTemplates(), connectionNames(), segmentNames()]);
const errorsIn = (flow: Flow, all: Usable) => validateFlow(flow, ...all).filter((p) => p.level === "error");
const allTemplates = async (): Promise<TemplateInfo[]> => (await Template.find()).map(templateRow);
export const segmentNames = async (): Promise<SegmentName[]> => (await Segment.find().sort({ name: 1 }).lean()).map((s) => ({ id: String(s._id), name: s.name }));

export async function workflowRows(): Promise<WorkflowRow[]> {
  const [workflows, all, last] = await Promise.all([
    Workflow.find().sort({ updatedAt: -1 }), usable(),
    WorkflowRun.aggregate<{ _id: unknown; run: WorkflowRunFields }>([{ $sort: { workflowId: 1, at: -1 } }, { $group: { _id: "$workflowId", run: { $first: { at: "$at", status: "$status", error: "$error" } } } }]),
  ]);
  const lastOf = new Map(last.map((l) => [String(l._id), l.run]));
  return workflows.map((w) => {
    const run = lastOf.get(String(w._id));
    const sent = new Set(w.flow.boxes.toSorted((a, b) => a.no - b.no).flatMap((b) => (b.type === "template" ? [b.data.templateId] : [])));
    return {
      id: String(w._id), name: w.name, active: w.active, on: w.on, uses: [...new Set(w.flow.boxes.map((b) => b.type))].filter((t) => t !== "trigger"),
      branches: Math.max(1, ...w.flow.boxes.map((b) => (b.type === "check" ? b.data.rules.length : 1))), templates: [...sent].flatMap((id) => all[0].find((t) => t.id === id)?.name ?? []),
      errors: errorsIn(w.flow, all).length, updatedAt: w.updatedAt.toISOString(), lastRun: run ? { at: run.at.toISOString(), status: run.status, error: run.error } : null,
      when: (w.on === "time" && triggerOf(w.flow).when) || null, nextAt: w.nextAt?.toISOString() ?? null,
    };
  });
}

/** `site`: the address of this app, for people who may change workflows. The others see neither the workflow's address nor the keys in its calls. */
export const workflowFull = (w: WorkflowDoc, site: string | null): WorkflowFull => ({ id: String(w._id), name: w.name, active: w.active, flow: site === null ? withoutKeys(w.flow) : w.flow, version: w.version, address: site === null ? null : `${site}/webhooks/workflow/${w.key}` });

const withoutKeys = (flow: Flow): Flow => ({
  ...flow,
  boxes: flow.boxes.map((b) => (b.type === "call" ? { ...b, data: { ...b.data, url: b.data.url.replace(/\?.*/s, "?..."), headers: b.data.headers.map((h) => ({ ...h, value: "..." })) } } : b)),
});

export async function findWorkflow(id: string): Promise<WorkflowDoc> {
  const workflow = await Workflow.findById(id);
  if (!workflow) throw new HttpError(404, "This workflow no longer exists.");
  return workflow;
}

export const makeWorkflow = (name: string, flow: Flow, by: UserDoc) => Workflow.create({ name, flow, on: triggerOf(flow).on, key: newSecret(), updatedBy: by._id });

export async function saveWorkflow(id: string, change: { name: string; flow: Flow; version: number }, by: UserDoc): Promise<WorkflowDoc> {
  const { active, flow: before } = await findWorkflow(id);
  if (active) await assertCanBeLive(change.flow);
  // A start that is due this very moment is kept, unless its time was changed.
  const start = (flow: Flow) => JSON.stringify([triggerOf(flow).on, triggerOf(flow).when]);
  const nextAt = active && start(before) !== start(change.flow) ? { nextAt: nextStart(change.flow, new Date()) } : {};
  const saved = await Workflow.findOneAndUpdate(
    { _id: id, version: change.version, active },
    { $set: { name: change.name, flow: change.flow, on: triggerOf(change.flow).on, updatedBy: by._id, ...nextAt }, $inc: { version: 1 } },
    { returnDocument: "after" },
  );
  if (!saved) throw new HttpError(409, "Someone else changed this workflow while you had it open. Open it again to see their version.");
  return saved;
}

export async function switchWorkflow(id: string, active: boolean): Promise<WorkflowDoc> {
  const workflow = await findWorkflow(id);
  if (active) await assertCanBeLive(workflow.flow);
  workflow.active = active;
  workflow.nextAt = active ? nextStart(workflow.flow, new Date()) : null;
  return workflow.save();
}

async function assertCanBeLive(flow: Flow) {
  const problems = errorsIn(flow, await usable());
  if (problems.length) throw new HttpError(422, `Fix ${problems.length === 1 ? "one problem" : `${problems.length} problems`} before this workflow can be on.`, { problems });
}
