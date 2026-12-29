import { Router, type Response } from "express";
import type { QueryFilter } from "mongoose";
import { z } from "zod";
import type { ContactList, ContactPage, ContactRow, ContactSetup, ImportResult, Segment as SegmentRow } from "../../../shared/api.ts";
import { fieldValue, keyFrom, OWN_FIELDS, phoneFrom, type FieldDef, type Filter } from "../../../shared/contacts.ts";
import { BUILT_IN_WORDS, NAME } from "../../../shared/flow.ts";
import { HttpError, idOf, me, read, requireAccess, seesAll } from "../http.ts";
import { Alert, Contact, Field, Message, Receiver, Segment, Session, User, Workflow, type ContactDoc, type ContactFields } from "../models.ts";
import { record } from "../services/activity.ts";
import { containing, customFields, queryOf } from "../services/audience.ts";
import { isDuplicate, optOut, setField } from "../services/contacts.ts";
import { contactData, tell } from "../services/hooks.ts";

const PAGE = 50;
type Query = QueryFilter<ContactFields>;

/** People who may not see everyone only ever get the contacts assigned to them. */
export const visibleTo = (res: Response): Query => (seesAll(res) ? {} : { assignedTo: me(res)._id });

export const contactRow = (c: ContactDoc): ContactRow => ({
  id: String(c._id), name: c.name, phone: c.phone ?? null, city: c.city, salesAgent: c.salesAgent, engagement: c.engagement ?? null, optedOut: c.optedOut,
  custom: Object.fromEntries(c.custom ?? []), tags: [...c.tags], assignedTo: c.assignedTo ? String(c.assignedTo) : null,
  handedOver: !!c.handoverUntil && c.handoverUntil > new Date(), unread: c.unread, lastMessage: c.lastMessage, lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
});

export function search(q: string): Query {
  const text = q.trim();
  if (!text) return {};
  const part = containing(text);
  const digits = text.replace(/[\s+-]/g, "");
  return { $or: [{ name: part }, { city: part }, ...(/^\d{3,}$/.test(digits) ? [{ phone: { $regex: digits } }] : [])] } as Query;
}

export async function pageOf(filter: Query, sort: Record<string, 1 | -1>, page: number): Promise<ContactPage> {
  const found = await Contact.find(filter).sort(sort).skip(page * PAGE).limit(PAGE + 1);
  return { items: found.slice(0, PAGE).map(contactRow), more: found.length > PAGE };
}

export async function visibleContact(id: string, res: Response): Promise<ContactDoc> {
  const contact = await Contact.findOne({ $and: [{ _id: id }, visibleTo(res)] });
  if (!contact) throw new HttpError(404, "Not found.");
  return contact;
}

const Values = z.record(z.string().max(60), z.string().max(500));
const Tags = z.array(z.string().trim().min(1).max(40)).max(30);
const Id = z.string().regex(/^[a-f0-9]{24}$/);
export const FilterSchema: z.ZodType<Filter> = z.object({
  match: z.enum(["all", "any"]),
  rules: z.array(z.object({ field: z.string().max(60), op: z.enum(["is", "isNot", "has", "empty", "filled", "atLeast", "atMost", "within", "notWithin", "before"]), value: z.string().max(200) })).max(20),
});

/** Puts checked values on a contact. An opt-out stays: only `allowOffers` lifts it. */
function putValues(contact: ContactDoc, values: Record<string, string>, fields: FieldDef[]) {
  for (const [key, given] of Object.entries(values)) {
    const field = fields.find((f) => f.key === key);
    if (!field) throw new HttpError(400, `There is no field "${key}".`);
    const value = fieldValue(field, given);
    if (value === null) throw new HttpError(422, `"${given}" does not fit the field "${field.label}".`);
    if (key === "engagement" && !value && !contact.optedOut) contact.engagement = null;
    else if (!(key === "engagement" && contact.optedOut)) setField(contact, key, value, new Date());
  }
}

export const contactRoutes = Router();
contactRoutes.use(requireAccess("contacts"));

const ListQuery = z.object({ q: z.string().max(100).default(""), page: z.coerce.number().int().min(0).default(0), segment: Id.or(z.literal("")).default(""), tag: z.string().max(40).default("") });

async function listFilter(res: Response, query: z.infer<typeof ListQuery>): Promise<Query> {
  const segment = query.segment ? await Segment.findById(query.segment).lean() : null;
  if (query.segment && !segment) throw new HttpError(404, "This segment no longer exists.");
  return { $and: [visibleTo(res), search(query.q), query.tag ? { tags: query.tag } : {}, segment ? await queryOf(segment.filter) : {}] } as Query;
}

contactRoutes.get("/", async (req, res) => {
  const query = read(ListQuery, req.query);
  const filter = await listFilter(res, query);
  const [page, total] = await Promise.all([pageOf(filter, { createdAt: -1, _id: -1 }, query.page), Contact.countDocuments(filter)]);
  res.json({ ...page, total } satisfies ContactList);
});

/** Everything in the list, for an Excel file. */
contactRoutes.get("/all", requireAccess("contacts", "change"), async (req, res) => {
  const found = await Contact.find(await listFilter(res, read(ListQuery, req.query))).sort({ createdAt: -1, _id: -1 }).limit(100_000);
  await record(me(res), `Downloaded ${found.length} contacts`, "/contacts");
  res.json(found.map(contactRow));
});

contactRoutes.get("/setup", async (_req, res) => {
  const [fields, tags, segments] = await Promise.all([customFields(), Contact.distinct("tags", visibleTo(res)), Segment.find().sort({ name: 1 }).lean()]);
  const rows = await Promise.all(segments.map(async (s): Promise<SegmentRow> => {
    // A segment about a deleted field finds nobody.
    const count = await queryOf(s.filter).then((q) => Contact.countDocuments({ $and: [visibleTo(res), q] }), () => 0);
    return { id: String(s._id), name: s.name, filter: s.filter, count, createdAt: s.createdAt.toISOString() };
  }));
  // MongoDB also names the empty value of contacts without tags.
  res.json({ fields, tags: tags.filter(Boolean).sort(), segments: rows } satisfies ContactSetup);
});

contactRoutes.post("/", async (req, res) => {
  const { phone: given, values, tags } = read(z.object({ phone: z.string().max(40), values: Values, tags: Tags.default([]) }), req.body);
  const phone = phoneFrom(given);
  if (!phone) throw new HttpError(422, "Write a 10-digit mobile number, or a foreign number with + in front.");
  const contact = new Contact({ phone, tags });
  putValues(contact, values, [...OWN_FIELDS, ...await customFields()]);
  try { await contact.save(); } catch (e) { throw isDuplicate(e) ? new HttpError(409, "There is already a contact with this number.") : e; }
  await tell("contact.added", contactData(contact));
  await record(me(res), `Added the contact ${contact.name || phone}`, "/contacts");
  res.status(201).json(contactRow(contact));
});

contactRoutes.patch("/:id", async (req, res) => {
  const { values, tags, assignedTo, allowOffers } = read(z.object({ values: Values.default({}), tags: Tags.optional(), assignedTo: Id.nullable().optional(), allowOffers: z.boolean().optional() }), req.body);
  const contact = await visibleContact(idOf(req), res);
  putValues(contact, values, [...OWN_FIELDS, ...await customFields()]);
  if (tags) contact.tags = [...new Set(tags)];
  if (assignedTo !== undefined) contact.assignedTo = (await personOrNull(assignedTo)) as never;
  if (allowOffers === true && contact.optedOut) {
    contact.set({ optedOut: false, optedOutAt: null, engagement: contact.engagement === "Stop" ? null : contact.engagement });
    await record(me(res), `Allowed offers again for ${contact.name || contact.phone}`, `/chats/${contact._id}`);
  }
  if (allowOffers === false && !contact.optedOut) optOut(contact, new Date());
  await contact.save();
  await tell("contact.changed", contactData(contact));
  res.json(contactRow(contact));
});

export async function personOrNull(id: string | null) {
  if (id && !(await User.exists({ _id: id, active: true }))) throw new HttpError(422, "This person is no longer in the team.");
  return id;
}

/** The same change for many contacts. */
contactRoutes.post("/bulk", async (req, res) => {
  const body = read(z.discriminatedUnion("action", [
    z.object({ action: z.literal("tag"), ids: z.array(Id).min(1).max(500), tag: z.string().trim().min(1).max(40) }),
    z.object({ action: z.literal("untag"), ids: z.array(Id).min(1).max(500), tag: z.string().trim().min(1).max(40) }),
    z.object({ action: z.literal("assign"), ids: z.array(Id).min(1).max(500), userId: Id.nullable() }),
    z.object({ action: z.literal("delete"), ids: z.array(Id).min(1).max(500) }),
  ]), req.body);
  const theirs: Query = { $and: [visibleTo(res), { _id: { $in: body.ids } }] };
  switch (body.action) {
    case "tag": res.json({ done: (await Contact.updateMany(theirs, { $addToSet: { tags: body.tag } })).matchedCount }); return;
    case "untag": res.json({ done: (await Contact.updateMany(theirs, { $pull: { tags: body.tag } })).matchedCount }); return;
    case "assign": res.json({ done: (await Contact.updateMany(theirs, { assignedTo: await personOrNull(body.userId) })).matchedCount }); return;
    case "delete": {
      // Whoever asked for no offers must stay known. Otherwise the next import would bring them back as new.
      const ids = await Contact.find({ $and: [theirs, { optedOut: false }] }).distinct("_id");
      await Promise.all([Message, Alert, Session, Receiver].map((m) => (m as typeof Message).deleteMany({ contactId: { $in: ids } })));
      await Contact.deleteMany({ _id: { $in: ids } });
      if (ids.length) await record(me(res), `Deleted ${ids.length} contacts with their chats`, "/contacts");
      res.json({ done: ids.length, kept: body.ids.length - ids.length });
    }
  }
});

/** Part of a file. The web app reads the file and sends its rows in parts, with the row numbers of the file. */
const Row = z.object({ row: z.number().int(), phone: z.string().max(60), values: Values });
contactRoutes.post("/import", async (req, res) => {
  const { rows, tag, first } = read(z.object({ rows: z.array(Row).min(1).max(500), tag: z.string().trim().max(40).default(""), first: z.boolean().default(true) }), req.body);
  const fields = [...OWN_FIELDS, ...await customFields()];
  const result: ImportResult = { added: 0, updated: 0, same: 0, skipped: [] };
  const byPhone = new Map<string, z.infer<typeof Row>>();
  for (const row of rows) {
    const phone = phoneFrom(row.phone);
    if (!phone) { result.skipped.push({ row: row.row, reason: row.phone.trim() ? `"${row.phone.trim()}" is not a full number` : "No number" }); continue; }
    const earlier = byPhone.get(phone);
    if (earlier) { result.skipped.push({ row: row.row, reason: `Same number as row ${earlier.row}` }); continue; }
    byPhone.set(phone, row);
  }
  const known = new Map((await Contact.find({ phone: { $in: [...byPhone.keys()] } })).map((c) => [c.phone!, c]));
  const changed: ContactDoc[] = [];
  for (const [phone, { row, values }] of byPhone) {
    const contact = known.get(phone) ?? new Contact({ phone });
    // An empty cell never wipes out what is already there.
    const filled = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim()));
    try { putValues(contact, filled, fields); } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      result.skipped.push({ row, reason: e.message });
      continue;
    }
    if (tag && !contact.tags.includes(tag)) contact.tags.push(tag);
    if (contact.isNew) result.added++;
    else if (contact.isModified()) result.updated++;
    else { result.same++; continue; }
    changed.push(contact);
  }
  if (changed.length) await Contact.bulkSave(changed, { ordered: false });
  if (first) await record(me(res), "Imported contacts from a file", "/contacts");
  res.json(result);
});

export const FieldBody = z.object({ label: z.string().trim().min(1, "write the field's name").max(40), kind: z.enum(["text", "number", "date", "choice"]), choices: z.array(z.string().trim().min(1).max(60)).max(50).default([]) })
  .refine((f) => f.kind !== "choice" || f.choices.length > 0, { path: ["choices"], message: "write at least one choice" });

/** The field with the key that its name gives. */
export function fieldFrom(body: z.infer<typeof FieldBody>): FieldDef {
  const key = keyFrom(body.label);
  if (!NAME.test(key)) throw new HttpError(422, "Write the field's name with English letters.");
  if (BUILT_IN_WORDS.includes(key)) throw new HttpError(409, `"${body.label}" is there already.`);
  return { ...body, key };
}

contactRoutes.post("/fields", async (req, res) => {
  const body = fieldFrom(read(FieldBody, req.body));
  try { await Field.create(body); } catch (e) { throw isDuplicate(e) ? new HttpError(409, `There is already a field "${body.label}".`) : e; }
  await record(me(res), `Added the contact field ${body.label}`, "/contacts/fields");
  res.status(201).json(body satisfies FieldDef);
});

contactRoutes.delete("/fields/:key", async (req, res) => {
  const key = String(req.params.key);
  const used = await Segment.findOne({ "filter.rules.field": `custom.${key}` }).lean();
  if (used) throw new HttpError(409, `The segment "${used.name}" uses this field. Change that first.`);
  const field = await Field.findOneAndDelete({ key });
  if (field) await record(me(res), `Removed the contact field ${field.label}`, "/contacts/fields");
  res.json({});
});

export const SegmentBody = z.object({ name: z.string().trim().min(1, "give the segment a name").max(80), filter: FilterSchema });

contactRoutes.post("/segments/count", requireAccess("contacts", "see"), async (req, res) => {
  const { filter } = read(z.object({ filter: FilterSchema }), req.body);
  res.json({ count: await Contact.countDocuments({ $and: [visibleTo(res), await queryOf(filter)] }) });
});

contactRoutes.post("/segments", async (req, res) => {
  const body = read(SegmentBody, req.body);
  await queryOf(body.filter);
  const made = await Segment.create(body);
  res.status(201).json({ id: String(made._id) });
});

contactRoutes.put("/segments/:id", async (req, res) => {
  const body = read(SegmentBody, req.body);
  await queryOf(body.filter);
  if (!(await Segment.findByIdAndUpdate(idOf(req), body))) throw new HttpError(404, "This segment no longer exists.");
  res.json({});
});

contactRoutes.delete("/segments/:id", async (req, res) => {
  const used = await Workflow.findOne({ active: true, "flow.boxes.data.segmentId": idOf(req) }).lean();
  if (used) throw new HttpError(409, `The workflow "${used.name}" still needs this segment.`);
  await Segment.deleteOne({ _id: idOf(req) });
  res.json({});
});
