import { z } from "zod";
import type { Flow } from "../../shared/flow.ts";

/** The shape of a drawing. Whether it makes sense as a bot is for validateFlow. */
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
  check: z.object({ value: short, rules: z.array(z.object({ id: key, op: z.enum(["equals", "contains", "between", "empty"]), a: short, b: short })).max(50) }),
  counter: z.object({ name: short, prefix: short, digits: z.number().int(), saveAs: short }),
  sheet: z.object({ link: short, tab: short, columns: z.array(z.object({ id: key, header: short, value: text })).max(100) }),
  goto: z.object({ boxId: z.string().max(100) }),
  alert: z.object({ userIds: z.array(z.string().regex(/^[a-f0-9]{24}$/)).max(50), text }),
  handover: z.object({ userId: z.string().regex(/^[a-f0-9]{24}$/).nullable() }),
  complaint: z.object({ area: text, machineNo: text, category: text, issue: text, photo: text, prefix: short, digits: z.number().int(), saveAs: short }),
};
const base = { id: key, no: z.number().int(), position: z.object({ x: z.number(), y: z.number() }) };

export const FlowSchema: z.ZodType<Flow> = z.object({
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
  ])).max(500),
  lines: z.array(z.object({ id: z.string().min(1).max(300), source: key, sourceHandle: key, target: key })).max(2000),
});
