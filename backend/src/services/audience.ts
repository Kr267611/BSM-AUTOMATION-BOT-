/** Finds the contacts that a segment or a campaign means. */
import type { QueryFilter } from "mongoose";
import type { Audience, RetargetResult } from "../../../shared/api.ts";
import { ruleFields, ruleProblem, type FieldDef, type Filter, type Rule, type RuleField } from "../../../shared/contacts.ts";
import { HttpError } from "../http.ts";
import { Campaign, Contact, Field, Receiver, Segment, type ContactFields } from "../models.ts";

const DAY = 24 * 3600_000;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const containing = (text: string) => ({ $regex: escape(text), $options: "i" });

export async function customFields(): Promise<FieldDef[]> {
  return (await Field.find().sort({ createdAt: 1 }).lean()).map((f) => ({ key: f.key, label: f.label, kind: f.kind, choices: f.choices }));
}

export async function assertFilter(filter: Filter) {
  if (!filter.rules.length) throw new HttpError(422, "Add at least one rule.");
  const fields = ruleFields(await customFields(), []);
  const problem = filter.rules.map((r) => ruleProblem(r, fields)).find(Boolean);
  if (problem) throw new HttpError(422, problem);
}

type Query = QueryFilter<ContactFields>;

export async function queryOf(filter: Filter, now = new Date()): Promise<Query> {
  await assertFilter(filter);
  const fields = ruleFields(await customFields(), []);
  const rules = filter.rules.map((r) => ruleQuery(r, fields.find((f) => f.key === r.field)!, now));
  return { [filter.match === "all" ? "$and" : "$or"]: rules };
}

function ruleQuery({ field, op, value }: Rule, { kind }: RuleField, now: Date): object {
  const text = value.trim();
  const same = { $regex: `^${escape(text)}$`, $options: "i" };
  const ago = op === "within" || op === "before" ? new Date(now.getTime() - Number(text) * DAY) : now;
  // Our own dates are kept as text like 2026-12-31, which sorts in the right order.
  const day = ago.toISOString().slice(0, 10);
  const number = { $convert: { input: `$${field}`, to: "double", onError: null, onNull: null } };
  const nothing = kind === "time" ? [null] : [null, ""];
  switch (op) {
    case "is": return kind === "number" ? { $expr: { $eq: [number, Number(text)] } } : { [field]: same };
    case "isNot": return { [field]: { $not: same } };
    case "has": return { [field]: containing(text) };
    case "empty": return kind === "tag" ? { "tags.0": { $exists: false } } : { [field]: { $in: nothing } };
    case "filled": return kind === "tag" ? { "tags.0": { $exists: true } } : { [field]: { $nin: nothing } };
    case "atLeast": return { $expr: { $gte: [number, Number(text)] } };
    // Nothing sorts before every number, so an empty value has to be left out by hand.
    case "atMost": return { $expr: { $and: [{ $ne: [number, null] }, { $lte: [number, Number(text)] }] } };
    case "within": return { [field]: kind === "date" ? { $gte: day } : { $gte: ago } };
    case "before": return { [field]: kind === "date" ? { $gt: "", $lt: day } : { $lt: ago } };
  }
}

const RESULTS: Record<RetargetResult, object> = {
  unread: { status: { $in: ["sent", "delivered"] }, repliedAt: null },
  noReply: { status: { $in: ["sent", "delivered", "read"] }, repliedAt: null },
  replied: { repliedAt: { $ne: null } },
  // 131049: this party has had enough offers for now, from us or from others. Trying again does not help.
  failed: { status: "failed", error: { $not: /131049/ } },
};
const RESULT_NAMES: Record<RetargetResult, string> = { unread: "did not read", noReply: "did not reply", replied: "replied", failed: "failed" };

/** `name`: how the audience is called in lists. */
export async function audienceQuery(audience: Audience): Promise<{ query: Query; name: string }> {
  const reachable = { $or: [{ phone: { $type: "string" } }, { waUserId: { $type: "string" } }] } as Query;
  switch (audience.kind) {
    case "all": return { query: reachable, name: "All contacts" };
    case "segment": {
      const segment = await Segment.findById(audience.segmentId).lean();
      if (!segment) throw new HttpError(422, "This segment no longer exists. Choose another one.");
      return { query: { $and: [reachable, await queryOf(segment.filter)] }, name: segment.name };
    }
    case "campaign": {
      const campaign = await Campaign.findById(audience.campaignId).lean();
      if (!campaign) throw new HttpError(422, "This campaign no longer exists. Choose another one.");
      const contactIds = await Receiver.find({ campaignId: campaign._id, ...RESULTS[audience.result] }).distinct("contactId");
      return { query: { $and: [reachable, { _id: { $in: contactIds } }] }, name: `${campaign.name}: ${RESULT_NAMES[audience.result]}` };
    }
  }
}

export async function countAudience(audience: Audience, category: string) {
  const { query } = await audienceQuery(audience);
  if (category !== "MARKETING") return { count: await Contact.countDocuments(query), optedOut: 0 };
  const [count, optedOut] = await Promise.all([Contact.countDocuments({ $and: [query, { optedOut: false }] }), Contact.countDocuments({ $and: [query, { optedOut: true }] })]);
  return { count, optedOut };
}
