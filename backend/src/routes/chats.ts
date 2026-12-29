import { Router } from "express";
import { Types } from "mongoose";
import { z } from "zod";
import type { Chat, SavedReply as SavedReplyRow } from "../../../shared/api.ts";
import { LIMITS } from "../../../shared/flow.ts";
import type { SlotValue } from "../../../shared/template.ts";
import { HttpError, idOf, me, mayHere, read, requireAccess } from "../http.ts";
import { Bot, Complaint, Contact, File, Message, SavedReply, Session, User, Workflow, type ContactDoc } from "../models.ts";
import { record } from "../services/activity.ts";
import { assertReady, headerFor, sendTemplate } from "../services/campaigns.ts";
import { markDone, WINDOW_MS, windowOpen } from "../services/contacts.ts";
import type { Deps } from "../services/conversation.ts";
import { fileOfMessage, kindOf, readFile } from "../services/files.ts";
import { sendOut, sendText } from "../services/outbox.ts";
import { valuesFor } from "../services/templates.ts";
import { NO_WHATSAPP } from "../whatsapp/sender.ts";
import { contactRow, pageOf, personOrNull, search, visibleContact, visibleTo } from "./contacts.ts";
import { sendFile } from "./files.ts";

const Query = z.object({ q: z.string().max(100).default(""), page: z.coerce.number().int().min(0).default(0), show: z.enum(["all", "waiting", "unread", "mine"]).default("all") });
const Id = z.string().regex(/^[a-f0-9]{24}$/);
export const SlotValues: z.ZodType<Record<string, SlotValue>> = z.record(z.string().max(80), z.object({ field: z.string().max(60).nullable(), text: z.string().max(500) }));

export function chatRoutes(deps: Deps) {
  const router = Router();

  router.get("/", async (req, res) => {
    const { q, page, show } = read(Query, req.query);
    const which = { all: {}, waiting: { handoverUntil: { $gt: new Date() } }, unread: { unread: { $gt: 0 } }, mine: { assignedTo: me(res)._id } }[show];
    res.json(await pageOf({ $and: [visibleTo(res), search(q), { lastMessageAt: { $ne: null } }, which] }, { lastMessageAt: -1, _id: -1 }, page));
  });

  router.get("/:id", async (req, res) => { res.json(await chatOf(await visibleContact(idOf(req), res))); });

  router.post("/:id/read", async (req, res) => {
    const contact = await visibleContact(idOf(req), res);
    await Contact.updateOne({ _id: contact._id }, { unread: 0 });
    res.json({});
  });

  router.post("/:id/done", async (req, res) => {
    const contact = await visibleContact(idOf(req), res);
    await markDone(String(contact._id));
    res.json({});
  });

  router.post("/:id/assign", requireAccess("everyone", "see"), async (req, res) => {
    const { userId } = read(z.object({ userId: Id.nullable() }), req.body);
    const contact = await visibleContact(idOf(req), res);
    await Contact.updateOne({ _id: contact._id }, { assignedTo: await personOrNull(userId) });
    const person = userId && await User.findById(userId).lean();
    await record(me(res), person ? `Gave the chat of ${contact.name || contact.phone} to ${person.name}` : `Took the chat of ${contact.name || contact.phone} back`, `/chats/${contact._id}`);
    res.json({});
  });

  router.post("/:id/reply", async (req, res) => {
    const body = read(z.union([
      z.object({ text: z.string().trim().min(1).max(LIMITS.text) }),
      z.object({ fileId: Id, caption: z.string().trim().max(LIMITS.textWithOptions).default("") }),
      z.object({ templateId: Id, values: SlotValues, headerFileId: Id.nullable().default(null) }),
    ]), req.body);
    const contact = await visibleContact(idOf(req), res);
    if (!deps.sender.ready) throw new HttpError(409, `${NO_WHATSAPP}.`);
    if (!("templateId" in body) && !windowOpen(contact, deps.now())) throw new HttpError(409, "The party last wrote more than 24 hours ago. WhatsApp allows only a template now.");
    const by = { userId: me(res)._id };

    // A person is on it now: bots keep quiet, apart from exact words.
    contact.set({ handoverUntil: new Date(deps.now().getTime() + WINDOW_MS), unread: 0 });
    await Session.deleteOne({ contactId: contact._id });

    if ("text" in body) await sendText(contact, { text: body.text }, by, deps);
    else if ("fileId" in body) {
      const file = await readFile(body.fileId);
      const waId = await atWhatsApp(body.fileId);
      const kind = kindOf(file.mime)!;
      await sendOut(contact, { file: { kind, waId, caption: body.caption, name: file.name } }, { ...by, kind: "media", text: kind === "audio" ? "" : body.caption, file: { waId, fileId: new Types.ObjectId(body.fileId), mime: file.mime, name: file.name } }, deps);
    } else {
      const template = await assertReady({ templateId: new Types.ObjectId(body.templateId), values: body.values, fileId: body.headerFileId ? new Types.ObjectId(body.headerFileId) : null, audience: { kind: "all" } }, deps);
      if (template.category !== "UTILITY" && contact.optedOut) throw new HttpError(409, "This party asked for no offers, so marketing templates cannot go to them.");
      const { values, missing } = valuesFor(template.content, body.values, contact);
      if (missing) throw new HttpError(422, `${missing}.`);
      const header = body.headerFileId ? await headerFor(new Types.ObjectId(body.headerFileId), await atWhatsApp(body.headerFileId), deps) : null;
      await sendTemplate(contact, template, values, header, by, deps);
    }
    res.json(await chatOf(contact));
  });

  async function atWhatsApp(fileId: string): Promise<string> {
    if (!(await File.exists({ _id: fileId, shared: true }))) throw new HttpError(404, "This file is no longer here.");
    try { return await deps.account!.upload(await readFile(fileId)); } catch (e) { throw new HttpError(409, `WhatsApp did not take the file. ${e instanceof Error ? e.message : ""}`); }
  }

  async function chatOf(contact: ContactDoc): Promise<Chat> {
    const [messages, complaints] = await Promise.all([
      Message.find({ contactId: contact._id }).sort({ at: -1, _id: -1 }).limit(200),
      Complaint.find({ contactId: contact._id }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);
    const [people, bots, workflows] = await Promise.all([
      User.find({ _id: { $in: messages.map((m) => m.userId).filter(Boolean) } }).select("name").lean(), Bot.find({ _id: { $in: messages.map((m) => m.botId).filter(Boolean) } }).select("name").lean(),
      Workflow.find({ _id: { $in: messages.map((m) => m.workflowId).filter(Boolean) } }).select("name").lean(),
    ]);
    const names = new Map([...people, ...bots, ...workflows].map((x) => [String(x._id), x.name]));
    return {
      contact: contactRow(contact),
      openUntil: windowOpen(contact, deps.now()) ? new Date(contact.lastInboundAt!.getTime() + WINDOW_MS).toISOString() : null,
      complaints: complaints.map((c) => ({ id: String(c._id), no: c.no, status: c.status })),
      messages: messages.reverse().map((m) => ({
        id: String(m._id), direction: m.direction, kind: m.kind, text: m.text, options: m.options ?? [], status: m.status, error: m.error ?? null, at: m.at.toISOString(),
        by: m.campaignId ? "Campaign" : m.marketing ? "Marketing" : m.n8n ? "n8n" : names.get(String(m.userId ?? m.botId ?? m.workflowId)) ?? null,
        file: m.file && (m.file.fileId || m.file.waId) ? { url: `/api/files/${m._id}`, mime: m.file.mime, name: m.file.name } : null,
      })),
    };
  }
  return router;
}

/** The photo or file of one message, for whoever may see its chat, and for complaints. */
export function messageFileRoutes(deps: Deps) {
  const router = Router();
  router.get("/:id", async (req, res) => {
    const message = await Message.findById(idOf(req));
    if (!message?.file) throw new HttpError(404, "Not found.");
    const forComplaint = mayHere(res, "complaints") && await Complaint.exists({ photoId: message._id });
    if (!forComplaint) await visibleContact(String(message.contactId), res);
    sendFile(res, await fileOfMessage(message, deps.account));
  });
  return router;
}

export const savedReplyRoutes = Router();
const ReplyBody = z.object({ name: z.string().trim().min(1, "give it a short name").max(60), text: z.string().trim().min(1, "write the reply").max(LIMITS.text) });

savedReplyRoutes.get("/", async (_req, res) => {
  res.json((await SavedReply.find().sort({ name: 1 }).lean()).map((r): SavedReplyRow => ({ id: String(r._id), name: r.name, text: r.text })));
});
savedReplyRoutes.use(requireAccess("templates", "change"));
savedReplyRoutes.post("/", async (req, res) => { res.status(201).json({ id: String((await SavedReply.create(read(ReplyBody, req.body)))._id) }); });
savedReplyRoutes.put("/:id", async (req, res) => {
  if (!(await SavedReply.findByIdAndUpdate(idOf(req), read(ReplyBody, req.body)))) throw new HttpError(404, "This reply no longer exists.");
  res.json({});
});
savedReplyRoutes.delete("/:id", async (req, res) => { await SavedReply.deleteOne({ _id: idOf(req) }); res.json({}); });
