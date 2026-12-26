import type { Types } from "mongoose";
import { HttpError } from "../http.ts";
import { File, Message, type MessageDoc } from "../models.ts";
import type { Account } from "../whatsapp/account.ts";
import type { FileKind } from "../whatsapp/sender.ts";

const MB = 1024 * 1024;
export const MAX_UPLOAD = 10 * MB;
/** What WhatsApp accepts and this app sends. */
const KINDS: Record<string, FileKind> = {
  "image/jpeg": "image", "image/png": "image", "video/mp4": "video", "audio/mpeg": "audio", "audio/ogg": "audio", "audio/mp4": "audio", "audio/aac": "audio", "application/pdf": "document", "text/plain": "document",
  "application/msword": "document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "document",
  "application/vnd.ms-excel": "document", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "document",
};
export const kindOf = (mime: string): FileKind | null => KINDS[mime.split(";")[0]!.trim().toLowerCase()] ?? null;

export async function keepUpload(name: string, mime: string, data: Buffer) {
  const type = mime.split(";")[0]!.trim().toLowerCase();
  const kind = kindOf(type);
  if (!kind) throw new HttpError(415, "WhatsApp does not take this kind of file. Use a JPG or PNG picture, an MP4 video, or a PDF, Word or Excel file.");
  if (!data.length) throw new HttpError(400, "This file is empty.");
  const max = kind === "image" ? 5 * MB : MAX_UPLOAD;
  if (data.length > max) throw new HttpError(413, `This file is too large: up to ${max / MB} MB for a ${kind === "image" ? "picture" : "file of this kind"}.`);
  return File.create({ name: name.slice(0, 200), mime: type, data, shared: true });
}

export async function readFile(id: string | Types.ObjectId): Promise<{ name: string; mime: string; data: Buffer }> {
  const file = await File.findById(id).select("+data");
  if (!file) throw new HttpError(404, "This file is no longer here.");
  return { name: file.name, mime: file.mime, data: Buffer.from(file.data) };
}

/** The photo or file in a message: our own copy, or WhatsApp's while it still has one. */
export async function fileOfMessage(message: MessageDoc, account: Account | null | undefined): Promise<{ name: string; mime: string; data: Buffer }> {
  const { file } = message;
  if (!file) throw new HttpError(404, "Not found.");
  if (file.fileId) return { ...(await readFile(file.fileId)), name: file.name };
  if (!file.waId || !account) throw new HttpError(409, "Files open here once the WhatsApp connection is set up.");
  try {
    return { name: file.name, ...(await account.download(file.waId)) };
  } catch (e) {
    throw new HttpError(410, e instanceof Error ? e.message : "WhatsApp no longer has this file");
  }
}

/** WhatsApp deletes files after some days. Those that a bot asked for are kept here. */
export async function keepFile(messageId: string, account: Account | null | undefined) {
  const message = await Message.findById(messageId);
  if (!message?.file?.waId || message.file.fileId || !account) return;
  const { mime, data } = await account.download(message.file.waId);
  const file = await File.create({ name: message.file.name, mime, data });
  await Message.updateOne({ _id: message._id }, { "file.fileId": file._id });
}
