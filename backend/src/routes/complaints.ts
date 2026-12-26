import { Router } from "express";
import { z } from "zod";
import { COMPLAINT_STATUSES, type ComplaintPage, type ComplaintRow, type ComplaintStatus } from "../../../shared/api.ts";
import { HttpError, idOf, me, read, requireAccess } from "../http.ts";
import { Complaint, Contact } from "../models.ts";
import { record } from "../services/activity.ts";
import { containing } from "../services/audience.ts";
import { addComplaint } from "../services/complaints.ts";
import { complaintData, tell } from "../services/hooks.ts";
import { personOrNull } from "./contacts.ts";

const PAGE = 50;
const Id = z.string().regex(/^[a-f0-9]{24}$/);
const words = z.string().trim().max(1000);
const Fields = z.object({ area: words, machineNo: words, category: words, issue: words });

export const complaintRoutes = Router();
complaintRoutes.use(requireAccess("complaints"));

type Populated = { contactId: { _id: unknown; name: string; phone: string | null } | null };
async function rows(filter: object, skip: number, limit: number): Promise<ComplaintRow[]> {
  const found = await Complaint.find(filter).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit).populate<Populated>("contactId", "name phone").lean();
  return found.map((c) => ({
    id: String(c._id), no: c.no, status: c.status, area: c.area, machineNo: c.machineNo, category: c.category, issue: c.issue, photo: c.photoId ? `/api/files/${c.photoId}` : null,
    contact: c.contactId && { id: String(c.contactId._id), name: c.contactId.name, phone: c.contactId.phone ?? null },
    assignedTo: c.assignedTo ? String(c.assignedTo) : null, notes: c.notes.map((n) => ({ by: n.by ?? "", text: n.text ?? "", at: n.at!.toISOString() })),
    createdAt: c.createdAt.toISOString(), closedAt: c.closedAt?.toISOString() ?? null,
  }));
}

async function matching(q: string) {
  const text = q.trim();
  if (!text) return {};
  const part = containing(text);
  const people = await Contact.find({ $or: [{ name: part }, { phone: part }] }).limit(500).distinct("_id");
  return { $or: [{ no: part }, { area: part }, { machineNo: part }, { category: part }, { issue: part }, { contactId: { $in: people } }] };
}

complaintRoutes.get("/", async (req, res) => {
  const { q, status, page } = read(z.object({ q: z.string().max(100).default(""), status: z.enum([...COMPLAINT_STATUSES, "all"]).default("all"), page: z.coerce.number().int().min(0).default(0) }), req.query);
  const filter = await matching(q);
  const [items, groups] = await Promise.all([
    rows({ ...filter, ...(status === "all" ? {} : { status }) }, page * PAGE, PAGE + 1), Complaint.aggregate<{ _id: ComplaintStatus; n: number }>([{ $match: filter }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
  ]);
  const counts = Object.fromEntries(COMPLAINT_STATUSES.map((s) => [s, groups.find((g) => g._id === s)?.n ?? 0])) as Record<ComplaintStatus, number>;
  res.json({ items: items.slice(0, PAGE), more: items.length > PAGE, counts } satisfies ComplaintPage);
});

/** For an Excel file. */
complaintRoutes.get("/all", async (_req, res) => { res.json(await rows({}, 0, 100_000)); });

complaintRoutes.get("/:id", async (req, res) => {
  const [row] = await rows({ _id: idOf(req) }, 0, 1);
  if (!row) throw new HttpError(404, "Not found.");
  res.json(row);
});

complaintRoutes.post("/", async (req, res) => {
  const { contactId, ...fields } = read(Fields.extend({ contactId: Id }), req.body);
  const contact = await Contact.findById(contactId);
  if (!contact) throw new HttpError(404, "This contact no longer exists.");
  if (!Object.values(fields).some(Boolean)) throw new HttpError(422, "Write what the complaint is about.");
  const complaint = await addComplaint(contact, fields);
  await record(me(res), `Registered the complaint ${complaint.no}`, `/complaints/${complaint._id}`);
  res.status(201).json({ id: String(complaint._id), no: complaint.no });
});

complaintRoutes.patch("/:id", async (req, res) => {
  const { note, assignedTo, ...change } = read(Fields.partial().extend({ status: z.enum(COMPLAINT_STATUSES).optional(), assignedTo: Id.nullable().optional(), note: words.optional() }), req.body);
  const complaint = await Complaint.findById(idOf(req));
  if (!complaint) throw new HttpError(404, "Not found.");
  const before = complaint.status;
  complaint.set(change);
  if (assignedTo !== undefined) complaint.set({ assignedTo: await personOrNull(assignedTo) });
  if (complaint.status !== before) complaint.closedAt = complaint.status === "Closed" ? new Date() : null;
  if (note) complaint.notes.push({ by: me(res).name, text: note, at: new Date() });
  await complaint.save();
  if (complaint.status !== before) await record(me(res), `Set the complaint ${complaint.no} to ${complaint.status}`, `/complaints/${complaint._id}`);
  const data = complaintData(complaint, await Contact.findById(complaint.contactId));
  await tell("complaint.changed", data);
  if (complaint.status !== before && complaint.status === "Closed") await tell("complaint.closed", data);
  res.json((await rows({ _id: complaint._id }, 0, 1))[0]);
});
