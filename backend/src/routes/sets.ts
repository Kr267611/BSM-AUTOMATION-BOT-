/** Adds a ready set from a file: fields, segments, templates, bots and workflows that belong together. In the file they know each other by name. */
import { Router } from "express";
import { z } from "zod";
import type { Area } from "../../../shared/access.ts";
import type { AddedSet } from "../../../shared/api.ts";
import { ruleFields, ruleProblem } from "../../../shared/contacts.ts";
import type { FlowKind } from "../../../shared/flow.ts";
import { flowOf } from "../flowSchema.ts";
import { HttpError, mayHere, me, read } from "../http.ts";
import { Bot, Field, Segment, Template, Workflow } from "../models.ts";
import { record } from "../services/activity.ts";
import { customFields } from "../services/audience.ts";
import { makeWorkflow } from "../services/workflows.ts";
import { FieldBody, fieldFrom, SegmentBody } from "./contacts.ts";
import { TemplateBody } from "./templates.ts";

const Drawing = z.object({ name: z.string().trim().min(1).max(100), flow: z.object({ boxes: z.array(z.looseObject({ type: z.string(), data: z.record(z.string(), z.unknown()) })).max(500), lines: z.array(z.unknown()) }) });
const list = <T extends z.ZodType>(item: T) => z.array(item).max(100).default([]);
const SetFile = z.object({
  bsmSet: z.literal(1, "this file is not a set for this app"), name: z.string().trim().min(1).max(100),
  fields: list(FieldBody), segments: list(SegmentBody), templates: list(TemplateBody.omit({ fileId: true })), bots: list(Drawing), workflows: list(Drawing),
});
type SetFile = z.infer<typeof SetFile>;

/** Stands for what is not made yet while the file is checked. */
const SOON = "0".repeat(24);
type Ids = { templates: Map<string, string>; segments: Map<string, string>; me: string };

/** The drawing with IDs in place of the names. */
function drawingOf(kind: FlowKind, { name, flow }: SetFile["bots"][number], ids: Ids) {
  const idOf = (all: Map<string, string>, what: string, wanted: unknown) => {
    if (!wanted) return "";
    const id = all.get(String(wanted));
    if (!id) throw new HttpError(422, `"${name}" uses the ${what} "${String(wanted)}", which is neither in the file nor in the app.`);
    return id;
  };
  const boxes = flow.boxes.map(({ data, ...box }) => ({ ...box, data: {
    ...data,
    ...(box.type === "template" ? { templateId: idOf(ids.templates, "template", data.templateId) } : {}),
    ...(box.type === "people" ? { segmentId: idOf(ids.segments, "segment", data.segmentId) } : {}),
    // Whoever adds the set gets its alerts, until someone else is chosen.
    ...(box.type === "alert" ? { userIds: [ids.me] } : {}),
  } }));
  const read = flowOf(kind).safeParse({ ...flow, boxes });
  if (!read.success) throw new HttpError(422, `The drawing "${name}" in this file cannot be read: ${read.error.issues[0]!.path.join(".")} ${read.error.issues[0]!.message}`);
  return read.data;
}

const AREA: Record<keyof AddedSet["added"], Area> = { fields: "contacts", segments: "contacts", templates: "templates", bots: "bots", workflows: "workflows" };

export const setRoutes = Router();

/** What is there already under the same name stays as it is, so a file can be added again. Nothing is switched on or sent to Meta. */
setRoutes.post("/", async (req, res) => {
  const file = read(SetFile, req.body);
  const parts = Object.keys(AREA) as (keyof typeof AREA)[];
  if (parts.some((part) => file[part].length && !mayHere(res, AREA[part], "change"))) throw new HttpError(403, "Your role does not allow everything that is in this file.");

  const [fields, segments, templates, bots, workflows] = await Promise.all([customFields(), Segment.find().lean(), Template.find().lean(), Bot.find().lean(), Workflow.find().lean()]);
  const here = {
    fields: new Set(fields.map((f) => f.key)), segments: new Map(segments.map((s) => [s.name, String(s._id)])), templates: new Map(templates.map((t) => [t.name, String(t._id)])),
    bots: new Set(bots.map((b) => b.name)), workflows: new Set(workflows.map((w) => w.name)),
  };
  const fresh = {
    fields: file.fields.map(fieldFrom).filter((f) => !here.fields.has(f.key)), segments: file.segments.filter((s) => !here.segments.has(s.name)), templates: file.templates.filter((t) => !here.templates.has(t.name)),
    bots: file.bots.filter((b) => !here.bots.has(b.name)), workflows: file.workflows.filter((w) => !here.workflows.has(w.name)),
  };

  // Everything is checked before the first thing is added.
  const all = ruleFields([...fields, ...fresh.fields], []);
  for (const { name, filter } of fresh.segments) {
    const problem = filter.rules.length ? filter.rules.map((r) => ruleProblem(r, all)).find(Boolean) : "It has no rules.";
    if (problem) throw new HttpError(422, `The segment "${name}" does not work. ${problem}`);
  }
  const ids: Ids = { templates: new Map([...fresh.templates.map((t) => [t.name, SOON] as const), ...here.templates]), segments: new Map([...fresh.segments.map((s) => [s.name, SOON] as const), ...here.segments]), me: String(me(res)._id) };
  fresh.bots.forEach((b) => drawingOf("bot", b, ids));
  fresh.workflows.forEach((w) => drawingOf("workflow", w, ids));

  await Field.create(fresh.fields);
  for (const s of fresh.segments) ids.segments.set(s.name, String((await Segment.create(s))._id));
  // Lists show the newest first, so the first of the file is added last.
  for (const t of fresh.templates.toReversed()) ids.templates.set(t.name, String((await Template.create(t))._id));
  for (const b of fresh.bots) await Bot.create({ name: b.name, flow: drawingOf("bot", b, ids), updatedBy: me(res)._id });
  for (const w of fresh.workflows.toReversed()) await makeWorkflow(w.name, drawingOf("workflow", w, ids), me(res));

  const added = { fields: fresh.fields.map((f) => f.label), segments: fresh.segments.map((s) => s.name), templates: fresh.templates.map((t) => t.name), bots: fresh.bots.map((b) => b.name), workflows: fresh.workflows.map((w) => w.name) };
  const kept = parts.reduce((n, part) => n + file[part].length - added[part].length, 0);
  await record(me(res), `Added the set "${file.name}" from a file`, "/automations");
  res.status(201).json({ name: file.name, added, kept } satisfies AddedSet);
});
