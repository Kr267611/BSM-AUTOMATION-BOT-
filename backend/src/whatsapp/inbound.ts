/** Reads what WhatsApp sends us. The format is Meta's Cloud API webhook; com.bot's calls are accepted when they carry it. */
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { Said } from "../engine/run.ts";

export type IncomingMessage = {
  type: "message"; id: string; phone: string | null; waUserId: string | null; name: string | null; at: Date; said: Said;
  /** The message of ours that this one answers. */
  replyTo?: string | null;
  file?: { waId: string; mime: string; name: string } | null;
};
export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";
export type StatusUpdate = { type: "status"; id: string; status: DeliveryStatus; error: string | null; billing?: { kind: string; charged: boolean } | null };
export type Incoming = IncomingMessage | StatusUpdate;

const Envelope = z.object({ entry: z.array(z.object({ changes: z.array(z.object({ value: z.looseObject({}) })) })).min(1) });
const Value = z.object({
  metadata: z.object({ phone_number_id: z.string() }).optional(),
  contacts: z.array(z.unknown()).default([]),
  messages: z.array(z.unknown()).default([]),
  statuses: z.array(z.unknown()).default([]),
});
const Contact = z.object({
  wa_id: z.string().optional(), user_id: z.string().optional(), profile: z.object({ name: z.string().optional() }).optional(),
});
const Reply = z.object({ id: z.string(), title: z.string() });
const Message = z.object({
  id: z.string(), from: z.string().optional(), from_user_id: z.string().optional(), timestamp: z.string().regex(/^\d+$/), type: z.string(),
  text: z.object({ body: z.string() }).optional(),
  button: z.object({ text: z.string(), payload: z.string().optional() }).optional(),
  interactive: z.object({ button_reply: Reply.optional(), list_reply: Reply.optional() }).optional(),
  context: z.object({ id: z.string().optional() }).optional(),
}).loose();
const File = z.object({ id: z.string(), mime_type: z.string().default(""), filename: z.string().default(""), caption: z.string().default("") });
const Status = z.object({
  id: z.string(), status: z.enum(["sent", "delivered", "read", "failed"]),
  errors: z.array(z.object({
    code: z.number().optional(), title: z.string().optional(), message: z.string().optional(),
    error_data: z.object({ details: z.string().optional() }).optional(),
  })).optional(),
  pricing: z.object({ billable: z.boolean().optional(), type: z.string().optional(), category: z.string() }).optional(),
});

const MEDIA = ["image", "video", "audio", "document", "sticker", "location", "contacts"];

/** `phoneNumberId`: ours. When given, calls about other numbers on the same account are skipped. */
export function parseWebhook(raw: unknown, phoneNumberId?: string): { understood: boolean; events: Incoming[] } {
  const envelope = findEnvelope(raw);
  if (!envelope) return { understood: false, events: [] };

  const events: Incoming[] = [];
  for (const change of envelope.entry.flatMap((e) => e.changes)) {
    const value = Value.safeParse(change.value).data;
    if (!value) continue;
    if (phoneNumberId && value.metadata && value.metadata.phone_number_id !== phoneNumberId) continue;
    const contacts = value.contacts.map((c) => Contact.safeParse(c).data).filter((c) => c !== undefined);
    for (const m of value.messages) {
      const event = readMessage(m, contacts);
      if (event) events.push(event);
    }
    for (const s of value.statuses) {
      const status = Status.safeParse(s).data;
      if (status) events.push({ type: "status", id: status.id, status: status.status, error: status.status === "failed" ? readError(status) : null, billing: readBilling(status) });
    }
  }
  return { understood: true, events };
}

/** Meta's envelope: the call itself, or one level inside it (as an object or as JSON text). */
function findEnvelope(raw: unknown): z.infer<typeof Envelope> | null {
  if (typeof raw !== "object" || raw === null) return null;
  for (const candidate of [raw, ...Object.values(raw)]) {
    const found = Envelope.safeParse(typeof candidate === "string" ? fromJson(candidate) : candidate);
    if (found.success) return found.data;
  }
  return null;
}

function fromJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

function readMessage(raw: unknown, contacts: z.infer<typeof Contact>[]): IncomingMessage | null {
  const m = Message.safeParse(raw).data;
  if (!m) return null;
  const said = readSaid(m);
  const contact = contacts.find((c) => (m.from && c.wa_id === m.from) || (m.from_user_id && c.user_id === m.from_user_id)) ?? (contacts.length === 1 ? contacts[0] : undefined);
  const phone = m.from || contact?.wa_id || null;
  const waUserId = m.from_user_id || contact?.user_id || null;
  if (!said || (!phone && !waUserId)) return null;
  return { type: "message", id: m.id, phone, waUserId, name: contact?.profile?.name || null, at: new Date(Number(m.timestamp) * 1000), said, replyTo: m.context?.id ?? null, file: readFile(m) };
}

function readFile(m: z.infer<typeof Message>): IncomingMessage["file"] {
  const file = File.safeParse(m[m.type]).data;
  return MEDIA.includes(m.type) && file ? { waId: file.id, mime: file.mime_type, name: file.filename } : null;
}

function readSaid(m: z.infer<typeof Message>): Said | null {
  if (m.type === "text" && m.text) return { kind: "text", text: m.text.body };
  if (m.type === "button" && m.button) return { kind: "button", text: m.button.text, replyId: m.button.payload ?? m.button.text };
  const reply = m.interactive?.button_reply ?? m.interactive?.list_reply;
  if (reply) return { kind: "button", text: reply.title, replyId: reply.id };
  if (MEDIA.includes(m.type)) {
    return { kind: "media", text: File.safeParse(m[m.type]).data?.caption ?? "" };
  }
  return null;
}

/** Meta is retiring "billable" in favour of "type", where only "regular" costs money. */
function readBilling({ pricing }: z.infer<typeof Status>): StatusUpdate["billing"] {
  return pricing ? { kind: pricing.category, charged: pricing.type ? pricing.type === "regular" : pricing.billable ?? true } : null;
}

function readError(status: z.infer<typeof Status>): string {
  const e = status.errors?.[0];
  if (!e) return "WhatsApp gave no reason";
  return [e.title ?? e.message, e.error_data?.details].filter(Boolean).join(": ") + (e.code ? ` (${e.code})` : "");
}

/** Meta signs each call with the app secret. An empty secret never passes. */
export function verifySignature(secret: string, body: Buffer, header: string | undefined): boolean {
  if (!secret || !header) return false;
  const expected = Buffer.from("sha256=" + createHmac("sha256", secret).update(body).digest("hex"));
  const given = Buffer.from(header);
  return given.length === expected.length && timingSafeEqual(given, expected);
}
