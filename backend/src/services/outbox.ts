/** Sends one message to a party and keeps it in their chat. */
import type { Types } from "mongoose";
import type { Out } from "../engine/run.ts";
import { Message, type ContactDoc, type MessageDoc } from "../models.ts";
import { MetaError } from "../whatsapp/graph.ts";
import type { Content } from "../whatsapp/sender.ts";
import { touch, windowOpen } from "./contacts.ts";
import type { Deps } from "./conversation.ts";

/** What the chat shows for it, and who sent it. */
export type Log = {
  text: string; kind?: "text" | "media" | "template"; options?: string[]; file?: { waId: string | null; fileId: Types.ObjectId | null; mime: string; name: string } | null;
  botId?: string; userId?: Types.ObjectId; campaignId?: Types.ObjectId; workflowId?: Types.ObjectId;
  marketing?: true; n8n?: true; ref?: string;
};

/** A failure is kept on the message and returned, not thrown, so that the caller can carry on. */
export async function sendOut(contact: ContactDoc, content: Content, log: Log, deps: Deps): Promise<{ message: MessageDoc; error: unknown }> {
  const message = await Message.create({ contactId: contact._id, direction: "out", kind: "text", ...log, status: "sending", at: deps.now() });
  let failure: unknown = null;
  try {
    if (!log.text.trim() && !log.file) throw new Error("The message was empty, because the values in it were empty");
    if (!("template" in content) && !windowOpen(contact, deps.now())) throw new Error("The party last wrote more than 24 hours ago, so only a template can be sent");
    const { id } = await deps.sender.send({ phone: contact.phone ?? null, waUserId: contact.waUserId ?? null }, content);
    message.set({ status: "sent", waMessageId: id });
  } catch (e) {
    failure = e;
    if (e instanceof MetaError) console.error("not sent", e.code, e.message);
    message.set({ status: "failed", error: e instanceof Error ? e.message : String(e) });
  }
  await message.save();
  if (!failure) await touch(contact, log.text || "(photo or file)", deps.now());
  return { message, error: failure };
}

export const sendText = (contact: ContactDoc, out: Out, log: Omit<Log, "text">, deps: Deps) => sendOut(contact, out, { ...log, text: out.text, options: out.options?.map((o) => o.label) }, deps);
