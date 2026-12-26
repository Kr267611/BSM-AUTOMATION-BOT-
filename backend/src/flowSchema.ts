import { z } from "zod";
import { HOOK_EVENTS, type HookEvent } from "../../shared/api.ts";
import { DATE_STYLES, kindOf, type DateStyle, type Flow, type FlowKind } from "../../shared/flow.ts";

/** The shape of a drawing. Whether it makes sense is for validateFlow. */
const key = z.string().min(1).max(100);
const text = z.string().max(10_000);
const short = z.string().max(500);

const data = {
  start: z.object({ match: z.enum(["exact", "contains", "firstOfDay"]), rows: z.array(z.object({ id: key, words: z.array(short).max(50) })).max(50) }),
  message: z.object({ text }),
  question: z.object({
    text, answer: z.enum(["options", "text", "photo"]), options: z.array(z.object({ id: key, label: short })).max(50), saveAs: short, retryText: text,
    maxRetries: z.number().int().min(0).max(10), waitMinutes: z.number().nullable(),
  }),
  save: z.object({ to: z.enum(["bot", "contact"]), field: short, value: text }),
  check: z.object({ value: short, rules: z.array(z.object({ id: key, op: z.enum(["equals", "contains", "between", "atLeast", "atMost", "empty"]), a: short, b: short })).max(50) }),
  counter: z.object({ name: short, prefix: short, digits: z.number().int(), saveAs: short }),
  sheet: z.object({ link: short, tab: short, columns: z.array(z.object({ id: key, header: short, value: text })).max(100) }),
  goto: z.object({ boxId: z.string().max(100) }),
  alert: z.object({ userIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(50), text }),
  handover: z.object({ userId: z.string().regex(/^[a-f0-9]{24}$/).nullable() }),
  complaint: z.object({ area: text, machineNo: text, category: text, issue: text, photo: text, prefix: short, digits: z.number().int(), saveAs: short }),
  trigger: z.object({ on: z.enum(["webhook", ...Object.keys(HOOK_EVENTS) as HookEvent[]]), fields: z.array(z.object({ id: key, name: short, example: z.string().max(2000) })).max(200), party: short }),
  date: z.object({ value: short, way: z.enum(["after", "before"]), amount: z.number(), unit: z.enum(["minutes", "hours", "days", "months"]), style: z.enum(Object.keys(DATE_STYLES) as [DateStyle, ...DateStyle[]]), saveAs: short }),
  template: z.object({ templateId: z.string().regex(/^([a-f0-9]{24})?$/), to: short, values: z.record(z.string().max(80), text), fileId: z.string().regex(/^[a-f0-9]{24}$/).nullable() }),
};
const base = { id: key, no: z.number().int(), position: z.object({ x: z.number(), y: z.number() }) };

const FlowSchema: z.ZodType<Flow> = z.object({
  boxes: z.array(z.discriminatedUnion("type", [
    z.object({ ...base, type: z.literal("start"), data: data.start }),
    z.object({ ...base, type: z.literal("message"), data: data.message }),
    z.object({ ...base, type: z.literal("question"), data: data.question }),
    z.object({ ...base, type: z.literal("save"), data: data.save }),
    z.object({ ...base, type: z.literal("check"), data: data.check }),
    z.object({ ...base, type: z.literal("counter"), data: data.counter }),
    z.object({ ...base, type: z.literal("sheet"), data: data.sheet }),
    z.object({ ...base, type: z.literal("goto"), data: data.goto }),
    z.object({ ...base, type: z.literal("alert"), data: data.alert }),
    z.object({ ...base, type: z.literal("handover"), data: data.handover }),
    z.object({ ...base, type: z.literal("complaint"), data: data.complaint }),
    z.object({ ...base, type: z.literal("trigger"), data: data.trigger }),
    z.object({ ...base, type: z.literal("date"), data: data.date }),
    z.object({ ...base, type: z.literal("template"), data: data.template }),
  ])).max(500),
  lines: z.array(z.object({ id: z.string().min(1).max(300), source: key, sourceHandle: key, target: key })).max(2000),
});
export const flowOf = (kind: FlowKind) => FlowSchema.refine((flow) => kindOf(flow) === kind, `not the drawing of a ${kind}`);
