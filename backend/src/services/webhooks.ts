/** Every webhook call is stored first and worked on from there, so that a restart or an error loses nothing. */
import { WebhookLog } from "../models.ts";
import { parseWebhook } from "../whatsapp/inbound.ts";
import { handleMessage, handleStatus, type Deps } from "./conversation.ts";

const MAX_TRIES = 5;

export async function processCall(id: string, deps: Deps) {
  const log = await WebhookLog.findByIdAndUpdate(id, { $inc: { tries: 1 } }, { returnDocument: "after" });
  if (!log) return;
  try {
    const { understood, events } = parseWebhook(log.raw, log.source === "meta" ? deps.phoneNumberId : undefined);
    for (const e of events) await (e.type === "message" ? handleMessage(e, deps) : handleStatus(e));
    await WebhookLog.updateOne({ _id: id }, { status: understood ? "done" : "notUnderstood", error: null });
  } catch (e) {
    await WebhookLog.updateOne({ _id: id }, { status: log.tries >= MAX_TRIES ? "failed" : "new", error: e instanceof Error ? e.message : String(e) });
  }
}

/** Calls that are still unfinished after a minute: the server stopped, or something failed. */
export async function retryCalls(deps: Deps) {
  const stuck = await WebhookLog.find({ status: "new", at: { $lt: new Date(Date.now() - 60_000) } }).sort({ at: 1 }).limit(100).select("_id").lean();
  for (const { _id } of stuck) await processCall(String(_id), deps);
}
