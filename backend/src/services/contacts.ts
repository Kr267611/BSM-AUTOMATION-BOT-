import { fieldValue } from "../../../shared/contacts.ts";
import { ENGAGEMENT } from "../../../shared/flow.ts";
import { readDate, writeDate } from "../engine/dates.ts";
import { Alert, Complaint, Contact, Field, Message, Receiver, Session, WorkflowRun, type ContactDoc } from "../models.ts";
import { contactData, tell } from "./hooks.ts";

export const WINDOW_MS = 24 * 3600_000;

type Known = { phone: string | null; waUserId: string | null; name: string | null };

/** The contact behind a message. Fills in whichever of phone, user ID and name was missing. */
export async function findOrCreateContact(who: Known): Promise<ContactDoc> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await findOrCreate(who);
    } catch (e) {
      // Two messages from a new party at the same moment: the second finds what the first created.
      if (!isDuplicate(e) || attempt === 5) throw e;
    }
  }
}

async function findOrCreate({ phone, waUserId, name }: Known): Promise<ContactDoc> {
  const byPhone = phone ? await Contact.findOne({ phone }) : null;
  const byId = waUserId ? await Contact.findOne({ waUserId }) : null;
  if (byPhone && byId && !byPhone._id.equals(byId._id)) await merge(byId, byPhone);
  const contact = byPhone ?? byId;
  if (!contact) {
    const made = await Contact.create({ phone, waUserId, name: name ?? "" });
    await tell("contact.added", contactData(made));
    return made;
  }
  if (phone) contact.phone = phone;
  if (waUserId) contact.waUserId = waUserId;
  if (name && !contact.name) contact.name = name;
  return contact.save();
}

/** The same person was first seen without a phone number. Their messages, and an opt-out above all, move across. */
async function merge(from: ContactDoc, into: ContactDoc) {
  await Message.updateMany({ contactId: from._id }, { contactId: into._id });
  await Alert.updateMany({ contactId: from._id }, { contactId: into._id });
  await Complaint.updateMany({ contactId: from._id }, { contactId: into._id });
  await WorkflowRun.updateMany({ contactId: from._id }, { contactId: into._id });
  await Session.deleteOne({ contactId: from._id });
  await Receiver.deleteMany({ contactId: from._id });
  await Contact.deleteOne({ _id: from._id });
  if (from.optedOut) optOut(into, from.optedOutAt ?? new Date());
  if (from.marketing && !into.marketing) into.marketing = from.marketing;
  if (from.lastInboundAt && (!into.lastInboundAt || from.lastInboundAt > into.lastInboundAt)) into.lastInboundAt = from.lastInboundAt;
}

export function isDuplicate(e: unknown): boolean {
  return (e as { code?: number } | null)?.code === 11000;
}

/** Remembers the newest message for the chat list. */
export async function touch(contact: ContactDoc, text: string, at: Date) {
  contact.lastMessage = text.slice(0, 200);
  if (!contact.lastMessageAt || at > contact.lastMessageAt) contact.lastMessageAt = at;
  await contact.save();
}

/** Marketing messages must never go to a contact with `optedOut`. Only staff can lift it. */
export function optOut(contact: ContactDoc, at: Date) {
  contact.optedOut = true;
  contact.optedOutAt = at;
  contact.engagement = "Stop";
}

export function windowOpen(contact: { lastInboundAt?: Date | null }, now: Date): boolean {
  return !!contact.lastInboundAt && now.getTime() - contact.lastInboundAt.getTime() < WINDOW_MS;
}

/** What bots and templates can use as {{words}}. */
export function fieldsOf(contact: ContactDoc): Record<string, string> {
  return {
    ...Object.fromEntries(contact.custom ?? []),
    name: contact.name,
    phone: contact.phone ?? "",
    city: contact.city,
    salesAgent: contact.salesAgent,
    engagement: contact.engagement ?? "",
  };
}

export function setField(contact: ContactDoc, field: string, value: string, now: Date) {
  switch (field) {
    case "phone":
      return;
    case "name": case "city": case "salesAgent":
      contact[field] = value;
      return;
    case "engagement": {
      const level = ENGAGEMENT.find((e) => e === value);
      if (level === "Stop") optOut(contact, now);
      else if (level) contact.engagement = level;
      return;
    }
    default:
      contact.custom.set(field, value);
  }
}

/** What a box saves. A date or number goes into its field in the form that segments compare. Anything else stays as it was written. */
export async function saveValue(contact: ContactDoc, field: string, value: string, now: Date) {
  const known = await Field.findOne({ key: field }).lean();
  const day = known?.kind === "date" ? readDate(value) : null;
  setField(contact, field, day ? writeDate(day, "iso") : (known && fieldValue(known, value)) ?? value, now);
  await contact.save();
}

/** The person has finished with the chat: bots answer normally again. */
export async function markDone(contactId: string) {
  await Contact.updateOne({ _id: contactId }, { handoverUntil: null });
}
