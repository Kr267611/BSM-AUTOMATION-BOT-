/** Campaigns: one template to many parties, in small batches. The list of receivers is kept, so a restart carries on where it stopped. */
import type { CampaignCounts, CampaignRow } from "../../../shared/api.ts";
import { MEDIA_HEADERS, plainText, slotsOf } from "../../../shared/template.ts";
import { HttpError } from "../http.ts";
import { Campaign, Contact, Receiver, Template, type CampaignDoc, type ContactDoc, type ReceiverDoc, type TemplateDoc } from "../models.ts";
import { whatNext } from "../whatsapp/graph.ts";
import { NO_WHATSAPP } from "../whatsapp/sender.ts";
import { audienceQuery } from "./audience.ts";
import type { Deps } from "./conversation.ts";
import { readFile } from "./files.ts";
import { sendOut, type Log } from "./outbox.ts";
import { templateSend, valuesFor } from "./templates.ts";

const MAX_TRIES = 4;
/** A send that has not ended by then belonged to a server that stopped. */
const LOST_MS = 3 * 60_000;

/** `batch` messages, then a pause, so that there are never more than that in `everyMs`. */
export type Speed = { batch: number; everyMs: number };
const SPEED: Speed = { batch: 10, everyMs: 1000 };

/** Sends what is due. `stop` ends the round after the current batch. */
export async function runCampaigns(deps: Deps, stop: () => boolean = () => false, speed = SPEED) {
  const now = deps.now();
  await Campaign.updateMany({ status: "Scheduled", scheduledAt: { $lte: now } }, { status: "Running", startedAt: now });
  await Receiver.updateMany({ status: "sending", triedAt: { $lt: new Date(now.getTime() - LOST_MS) } }, { status: "failed", error: "The server stopped during this send. It may have arrived, so it was not sent again." });
  for (const campaign of await Campaign.find({ status: "Running" }).sort({ startedAt: 1 })) {
    if (stop()) return;
    try { await run(campaign, deps, stop, speed); } catch (e) {
      console.error(`campaign ${campaign._id}`, e);
      await pause(campaign, e instanceof Error ? e.message : "Something went wrong");
    }
  }
}

const pause = (campaign: CampaignDoc, problem: string) => Campaign.updateOne({ _id: campaign._id, status: "Running" }, { status: "Paused", problem });

async function run(campaign: CampaignDoc, deps: Deps, stop: () => boolean, speed: Speed) {
  const template = await Template.findById(campaign.templateId);
  if (template?.status !== "Approved") { await pause(campaign, "Meta has not approved the template, or has stopped it"); return; }
  if (!campaign.listedAt) await listReceivers(campaign);
  const header = campaign.fileId ? await headerFor(campaign.fileId, campaign.waFileId, deps) : null;
  if (header && !campaign.waFileId) {
    campaign.waFileId = header.waId;
    await campaign.save();
  }

  while (!stop()) {
    const began = Date.now();
    const batch = (await Promise.all(Array.from({ length: speed.batch }, () => claim(campaign, deps.now())))).filter((r) => r !== null);
    if (!batch.length) break;
    const problems = (await Promise.all(batch.map((r) => sendOne(r, campaign, template, header, deps)))).filter((p) => p !== null);
    if (problems.length) { await pause(campaign, problems[0]!); return; }
    if (!(await Campaign.exists({ _id: campaign._id, status: "Running" }))) return;
    await new Promise((r) => setTimeout(r, Math.max(0, speed.everyMs - (Date.now() - began))));
  }
  if (!(await Receiver.exists({ campaignId: campaign._id, status: { $in: ["waiting", "sending"] } }))) {
    await Campaign.updateOne({ _id: campaign._id, status: "Running" }, { status: "Done", finishedAt: deps.now() });
  }
}

/** Safe to repeat: a party that is already on the list stays there once. */
async function listReceivers(campaign: CampaignDoc) {
  const { query } = await audienceQuery(campaign.audience);
  let some: { campaignId: unknown; contactId: unknown }[] = [];
  const save = async () => { if (some.length) await Receiver.bulkWrite(some.map((r) => ({ updateOne: { filter: r, update: { $setOnInsert: { status: "waiting", tries: 0, nextTryAt: new Date(0) } }, upsert: true } })) as never, { ordered: false }); some = []; };
  for await (const { _id } of Contact.find(query).select("_id").sort({ _id: 1 }).lean().cursor()) {
    some.push({ campaignId: campaign._id, contactId: _id });
    if (some.length === 500) await save();
  }
  await save();
  campaign.listedAt = new Date();
  await campaign.save();
}

const claim = (campaign: CampaignDoc, now: Date) => Receiver.findOneAndUpdate(
  { campaignId: campaign._id, status: "waiting", nextTryAt: { $lte: now } }, { $set: { status: "sending", triedAt: now }, $inc: { tries: 1 } }, { sort: { nextTryAt: 1, _id: 1 }, returnDocument: "after" });

/** Returns a problem that stops the whole campaign, or null. */
async function sendOne(receiver: ReceiverDoc, campaign: CampaignDoc, template: TemplateDoc, header: Header | null, deps: Deps): Promise<string | null> {
  // Only from "sending", because WhatsApp's own news about the message can be faster.
  const end = (change: object) => Receiver.updateOne({ _id: receiver._id, status: "sending" }, change);
  const contact = await Contact.findById(receiver.contactId);
  if (!contact) { await end({ status: "skipped", error: "The contact was deleted" }); return null; }
  // Looked at again here: they may have said stop while the campaign was running.
  if (template.category !== "UTILITY" && contact.optedOut) { await end({ status: "skipped", error: "They asked for no offers" }); return null; }
  const { values, missing } = valuesFor(template.content, campaign.values, contact);
  if (missing) { await end({ status: "skipped", error: missing }); return null; }

  const { message, error } = await sendTemplate(contact, template, values, header, { campaignId: campaign._id }, deps);
  if (!error) { await end({ status: "sent" }); return null; }
  const next = whatNext(error);
  const reason = message.error!;
  if (next === "failed" || (next === "tryAgain" && receiver.tries >= MAX_TRIES)) { await end({ status: "failed", error: reason }); return null; }
  // It will go out later, so this try does not belong in the chat.
  await message.deleteOne();
  await end({ status: "waiting", error: reason, nextTryAt: new Date(deps.now().getTime() + (next === "tryAgain" ? 30_000 * 2 ** receiver.tries : 0)) });
  return next === "stopAll" ? reason : null;
}

type Header = { waId: string; fileId: CampaignDoc["templateId"]; name: string; mime: string };

/** The picture or file of a template's heading, put at WhatsApp unless it is there already. */
export async function headerFor(fileId: CampaignDoc["templateId"], waId: string | null, deps: Deps): Promise<Header> {
  const file = await readFile(fileId);
  if (!waId && !deps.account) throw new Error(NO_WHATSAPP);
  return { waId: waId ?? await deps.account!.upload(file), fileId, name: file.name, mime: file.mime };
}

export async function sendTemplate(contact: ContactDoc, t: TemplateDoc, values: Record<string, string>, header: Header | null, by: Pick<Log, "campaignId" | "userId" | "workflowId" | "marketing" | "n8n" | "ref">, deps: Deps) {
  return sendOut(contact, { template: templateSend(t, values, header) }, { ...by, kind: "template", text: plainText(t.content, values), options: t.content.buttons.map((b) => b.text), file: header }, deps);
}

/** Stops a campaign from being started half ready. */
export async function assertReady(c: Pick<CampaignDoc, "templateId" | "values" | "fileId" | "audience">, deps: Deps): Promise<TemplateDoc> {
  if (!deps.sender.ready) throw new HttpError(409, `${NO_WHATSAPP}.`);
  const template = await Template.findById(c.templateId);
  if (!template) throw new HttpError(422, "Choose a template.");
  if (template.status !== "Approved") throw new HttpError(422, "Meta has not approved this template yet.");
  if (template.unsupported) throw new HttpError(422, template.unsupported);
  const empty = slotsOf(template.content).find((s) => { const v = c.values[s.key]; return !v || (!v.field && !v.text.trim()); });
  if (empty) throw new HttpError(422, `Say what goes into {{${empty.name}}}.`);
  if (MEDIA_HEADERS.includes(template.content.header.kind) && !c.fileId) throw new HttpError(422, "Add the picture or file for the heading.");
  await audienceQuery(c.audience);
  return template;
}

const NONE: CampaignCounts = { total: 0, waiting: 0, sent: 0, delivered: 0, read: 0, replied: 0, failed: 0, skipped: 0 };

export async function countsOf(ids: unknown[]): Promise<Map<string, CampaignCounts>> {
  const groups = await Receiver.aggregate<{ _id: { c: unknown; s: string }; n: number; replied: number }>([
    { $match: { campaignId: { $in: ids } } },
    { $group: { _id: { c: "$campaignId", s: "$status" }, n: { $sum: 1 }, replied: { $sum: { $cond: [{ $gt: ["$repliedAt", null] }, 1, 0] } } } },
  ]);
  const all = new Map<string, CampaignCounts>();
  for (const { _id, n, replied } of groups) {
    const c = all.get(String(_id.c)) ?? { ...NONE };
    all.set(String(_id.c), c);
    c.total += n;
    c.replied += replied;
    if (_id.s === "waiting" || _id.s === "sending") c.waiting += n;
    if (_id.s === "failed" || _id.s === "skipped") c[_id.s] += n;
    if (["sent", "delivered", "read"].includes(_id.s)) c.sent += n;
    if (["delivered", "read"].includes(_id.s)) c.delivered += n;
    if (_id.s === "read") c.read += n;
  }
  return all;
}

export const campaignRow = (c: CampaignDoc, counts?: CampaignCounts): CampaignRow => ({
  id: String(c._id), name: c.name, status: c.status, templateName: c.templateName, scheduledAt: c.scheduledAt?.toISOString() ?? null, startedAt: c.startedAt?.toISOString() ?? null, problem: c.problem, counts: counts ?? NONE,
});
