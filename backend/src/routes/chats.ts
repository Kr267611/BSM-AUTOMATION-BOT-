import { Router } from "express";
import { z } from "zod";
import type { Chat, ContactPage, ContactRow } from "../../../shared/api.ts";
import { HttpError, idOf, me, read, requireRole, seesAll } from "../http.ts";
import { Contact, Message, type ContactDoc, type UserDoc } from "../models.ts";
import { markDone } from "../services/contacts.ts";

const PAGE = 50;

/** Sales and CRM only ever get the contacts assigned to them. */
export const visibleTo = (user: UserDoc) => (seesAll(user) ? {} : { assignedTo: user._id });

const rowOf = (c: ContactDoc): ContactRow => ({
  id: String(c._id), name: c.name, phone: c.phone ?? null, city: c.city, salesAgent: c.salesAgent, engagement: c.engagement ?? null, optedOut: c.optedOut,
  custom: Object.fromEntries(c.custom ?? []), assignedTo: c.assignedTo ? String(c.assignedTo) : null,
  handedOver: !!c.handoverUntil && c.handoverUntil > new Date(), lastMessage: c.lastMessage, lastMessageAt: c.lastMessageAt?.toISOString() ?? null,
});

const Query = z.object({ q: z.string().max(100).default(""), page: z.coerce.number().int().min(0).default(0), waiting: z.literal("1").optional() });

function search(q: string) {
  const text = q.trim();
  if (!text) return {};
  const part = { $regex: text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
  const digits = text.replace(/[\s+-]/g, "");
  return { $or: [{ name: part }, { city: part }, ...(/^\d{3,}$/.test(digits) ? [{ phone: { $regex: digits } }] : [])] };
}

async function pageOf(filter: object, sort: Record<string, 1 | -1>, page: number): Promise<ContactPage> {
  const found = await Contact.find(filter).sort(sort).skip(page * PAGE).limit(PAGE + 1);
  return { items: found.slice(0, PAGE).map(rowOf), more: found.length > PAGE };
}

async function visibleContact(id: string, user: UserDoc): Promise<ContactDoc> {
  const contact = await Contact.findOne({ _id: id, ...visibleTo(user) });
  if (!contact) throw new HttpError(404, "Not found.");
  return contact;
}

export const contactRoutes = Router();

contactRoutes.get("/", async (req, res) => {
  const { q, page } = read(Query, req.query);
  res.json(await pageOf({ ...visibleTo(me(res)), ...search(q) }, { createdAt: -1, _id: -1 }, page));
});

contactRoutes.patch("/:id", requireRole("Admin", "MIS"), async (req, res) => {
  read(z.object({ optedOut: z.literal(false) }), req.body);
  const contact = await visibleContact(idOf(req), me(res));
  contact.set({ optedOut: false, optedOutAt: null, engagement: contact.engagement === "Stop" ? null : contact.engagement });
  res.json(rowOf(await contact.save()));
});

export const chatRoutes = Router();

chatRoutes.get("/", async (req, res) => {
  const { q, page, waiting } = read(Query, req.query);
  const filter = { ...visibleTo(me(res)), ...search(q), lastMessageAt: { $ne: null }, ...(waiting ? { handoverUntil: { $gt: new Date() } } : {}) };
  res.json(await pageOf(filter, { lastMessageAt: -1, _id: -1 }, page));
});

chatRoutes.get("/:id", async (req, res) => {
  const contact = await visibleContact(idOf(req), me(res));
  const messages = await Message.find({ contactId: contact._id }).sort({ at: -1, _id: -1 }).limit(200);
  const chat: Chat = {
    contact: rowOf(contact),
    messages: messages.reverse().map((m) => ({
      id: String(m._id), direction: m.direction, kind: m.kind, text: m.text, options: m.options ?? [], status: m.status, error: m.error ?? null, at: m.at.toISOString(),
    })),
  };
  res.json(chat);
});

chatRoutes.post("/:id/done", async (req, res) => {
  const contact = await visibleContact(idOf(req), me(res));
  await markDone(String(contact._id));
  res.json({});
});
