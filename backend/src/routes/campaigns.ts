import { Router } from "express";
import { z } from "zod";
import type { Audience, AudienceCount, CampaignFull, ReceiverRow } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { sheetIdFrom } from "../../../shared/flow.ts";
import { normalise } from "../../../shared/words.ts";
import { HttpError, idOf, me, read, requireAccess } from "../http.ts";
import { Campaign, Contact, Message, Receiver, SheetRow, User, type CampaignDoc } from "../models.ts";
import { record } from "../services/activity.ts";
import { audienceQuery, countAudience } from "../services/audience.ts";
import { rowsOfWords } from "../services/bots.ts";
import { assertReady, campaignRow, countsOf, headerFor } from "../services/campaigns.ts";
import type { Deps } from "../services/conversation.ts";
import { ratesNow } from "../services/costs.ts";
import { findTemplate, templateSend, valuesFor } from "../services/templates.ts";
import { SlotValues } from "./chats.ts";

const Id = z.string().regex(/^[a-f0-9]{24}$/);
const AudienceSchema: z.ZodType<Audience> = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("all") }), z.object({ kind: z.literal("segment"), segmentId: Id }),
  z.object({ kind: z.literal("campaign"), campaignId: Id, result: z.enum(["unread", "noReply", "replied", "failed"]) }),
]);
const Body = z.object({ name: z.string().trim().min(1, "give the campaign a name").max(100), templateId: Id, audience: AudienceSchema, values: SlotValues, fileId: Id.nullable().default(null) });
const RECEIVERS_PAGE = 50;

export function campaignRoutes(deps: Deps) {
  const router = Router();
  router.use(requireAccess("campaigns"));

  router.get("/", async (_req, res) => {
    const all = await Campaign.find().sort({ createdAt: -1 }).limit(200);
    const counts = await countsOf(all.map((c) => c._id));
    res.json(all.map((c) => campaignRow(c, counts.get(String(c._id)))));
  });

  router.post("/audience", requireAccess("campaigns", "see"), async (req, res) => {
    const { audience, category } = read(z.object({ audience: AudienceSchema, category: z.string().max(40) }), req.body);
    const rates = await ratesNow();
    res.json({ ...await countAudience(audience, category), rate: category === "UTILITY" ? rates.utility : rates.marketing } satisfies AudienceCount);
  });

  /** One message to one number, to see it on a real phone first. */
  router.post("/test", async (req, res) => {
    const { phone: given, ...body } = read(Body.omit({ name: true }).extend({ phone: z.string().max(40) }), req.body);
    const phone = phoneFrom(given);
    if (!phone) throw new HttpError(422, "Write a 10-digit mobile number, or a foreign number with + in front.");
    const draft = new Campaign({ ...body, name: "Test", templateName: "Test", createdBy: me(res)._id });
    const template = await assertReady(draft, deps);
    const contact = await Contact.findOne({ phone }) ?? new Contact({ phone, name: me(res).name });
    const { values, missing } = valuesFor(template.content, body.values, contact);
    if (missing) throw new HttpError(422, `${missing}. Add a text for when the field is empty.`);
    try {
      const header = draft.fileId ? await headerFor(draft.fileId, null, deps) : null;
      await deps.sender.send({ phone, waUserId: null }, { template: templateSend(template, values, header) });
    } catch (e) { throw new HttpError(409, `WhatsApp did not take it. ${e instanceof Error ? e.message : ""}`); }
    res.json({});
  });

  router.post("/", async (req, res) => {
    const body = read(Body, req.body);
    const [template, { name: audienceName }] = await Promise.all([findTemplate(body.templateId), audienceQuery(body.audience)]);
    const made = await Campaign.create({ ...body, templateName: template.name, audienceName, createdBy: me(res)._id });
    res.status(201).json({ id: String(made._id) });
  });

  router.get("/:id", async (req, res) => { res.json(await full(await find(idOf(req)))); });

  router.put("/:id", async (req, res) => {
    const body = read(Body, req.body);
    const campaign = await find(idOf(req));
    if (campaign.status !== "Draft") throw new HttpError(409, "This campaign has left the draft stage and cannot be changed. Copy it instead.");
    const [template, { name: audienceName }] = await Promise.all([findTemplate(body.templateId), audienceQuery(body.audience)]);
    await campaign.set({ ...body, templateName: template.name, audienceName }).save();
    res.json({ id: String(campaign._id) });
  });

  /** Starts it, now or at a later time. The background job does the sending. */
  router.post("/:id/start", async (req, res) => {
    const { at } = read(z.object({ at: z.iso.datetime({ offset: true }).nullable() }), req.body);
    const campaign = await find(idOf(req));
    const template = await assertReady(campaign, deps);
    if (!(await countAudience(campaign.audience, template.category)).count) throw new HttpError(422, "Nobody would get this campaign. Choose another audience.");
    const when = at ? new Date(at) : null;
    if (when && when <= deps.now()) throw new HttpError(422, "This time is already over. Choose a later one.");
    await move(campaign, ["Draft"], when ? { status: "Scheduled", scheduledAt: when } : { status: "Running", startedAt: deps.now() });
    await record(me(res), `${when ? "Scheduled" : "Started"} the campaign ${campaign.name}`, `/campaigns/${campaign._id}`);
    res.json({});
  });

  router.post("/:id/pause", async (req, res) => {
    const campaign = await find(idOf(req));
    await move(campaign, ["Running"], { status: "Paused", problem: null });
    await record(me(res), `Paused the campaign ${campaign.name}`, `/campaigns/${campaign._id}`);
    res.json({});
  });

  router.post("/:id/resume", async (req, res) => {
    const campaign = await find(idOf(req));
    await assertReady(campaign, deps);
    await move(campaign, ["Paused"], { status: "Running", problem: null });
    await record(me(res), `Continued the campaign ${campaign.name}`, `/campaigns/${campaign._id}`);
    res.json({});
  });

  /** Ends it for good. Whoever has not got the message yet will not get it. */
  router.post("/:id/stop", async (req, res) => {
    const campaign = await find(idOf(req));
    await move(campaign, ["Scheduled", "Running", "Paused"], { status: "Stopped", finishedAt: deps.now(), problem: null });
    await Receiver.updateMany({ campaignId: campaign._id, status: "waiting" }, { status: "skipped", error: "The campaign was stopped" });
    await record(me(res), `Stopped the campaign ${campaign.name}`, `/campaigns/${campaign._id}`);
    res.json({});
  });

  router.delete("/:id", async (req, res) => {
    const campaign = await find(idOf(req));
    if (campaign.status !== "Draft") throw new HttpError(409, "Only a draft can be deleted. The others stay as a record of what was sent.");
    await campaign.deleteOne();
    res.json({});
  });

  router.get("/:id/receivers", async (req, res) => {
    const { show, page } = read(z.object({ show: z.enum(["all", "replied", "read", "failed", "skipped", "waiting"]).default("all"), page: z.coerce.number().int().min(0).default(0) }), req.query);
    const which = { all: {}, replied: { repliedAt: { $ne: null } }, read: { status: "read" as const }, failed: { status: "failed" as const }, skipped: { status: "skipped" as const }, waiting: { status: { $in: ["waiting", "sending"] as const } } }[show];
    const items = await receivers(idOf(req), which, page * RECEIVERS_PAGE, RECEIVERS_PAGE + 1);
    res.json({ items: items.slice(0, RECEIVERS_PAGE), more: items.length > RECEIVERS_PAGE });
  });

  router.get("/:id/receivers/all", async (req, res) => { res.json(await receivers(idOf(req), {}, 0, 100_000)); });

  /** One row with the totals, for a Google Sheet that lists all campaigns. */
  router.post("/:id/sheet", async (req, res) => {
    const { link, tab } = read(z.object({ link: z.string(), tab: z.string().trim().min(1, "write the tab's name") }), req.body);
    const spreadsheetId = sheetIdFrom(link);
    if (!spreadsheetId) throw new HttpError(400, "This is not a Google Sheet link.");
    const campaign = await find(idOf(req));
    const c = (await countsOf([campaign._id])).get(String(campaign._id));
    const date = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" }).format(campaign.startedAt ?? campaign.createdAt);
    const cells = { Date: date, Campaign: campaign.name, Receivers: c?.total, Sent: c?.sent, Delivered: c?.delivered, Read: c?.read, Replied: c?.replied, Failed: c?.failed };
    await SheetRow.create({ spreadsheetId, tab, cells: Object.entries(cells).map(([header, value]) => ({ header, value: String(value ?? 0) })) });
    res.json({});
  });

  async function find(id: string): Promise<CampaignDoc> {
    const campaign = await Campaign.findById(id);
    if (!campaign) throw new HttpError(404, "This campaign no longer exists.");
    return campaign;
  }

  /** Only from the state that the person saw, because the background job changes it as well. */
  async function move(campaign: CampaignDoc, from: CampaignDoc["status"][], change: Partial<CampaignDoc>) {
    const moved = await Campaign.updateOne({ _id: campaign._id, status: { $in: from } }, change);
    if (!moved.matchedCount) throw new HttpError(409, "The campaign has moved on. Look at it again.");
  }

  async function full(campaign: CampaignDoc): Promise<CampaignFull> {
    const mine = { campaignId: campaign._id };
    const [counts, taps, reasons, cost, rows, by] = await Promise.all([
      countsOf([campaign._id]),
      Receiver.aggregate<{ _id: string; count: number }>([{ $match: { ...mine, tapped: { $ne: "" } } }, { $group: { _id: "$tapped", count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }, { $limit: 12 }]),
      Receiver.aggregate<{ _id: string; count: number }>([{ $match: { ...mine, status: { $in: ["failed", "skipped"] } } }, { $group: { _id: "$error", count: { $sum: 1 } } }, { $sort: { count: -1, _id: 1 } }, { $limit: 10 }]),
      Message.aggregate<{ amount: number }>([{ $match: mine }, { $group: { _id: null, amount: { $sum: "$cost" } } }]),
      rowsOfWords(), User.findById(campaign.createdBy).select("name").lean(),
    ]);
    return {
      ...campaignRow(campaign, counts.get(String(campaign._id))), templateId: String(campaign.templateId), audience: campaign.audience, audienceName: campaign.audienceName, values: campaign.values,
      fileId: campaign.fileId ? String(campaign.fileId) : null, taps: taps.map((t) => ({ text: t._id, count: t.count, row: rows.get(normalise(t._id)) ?? null })),
      reasons: reasons.map((r) => ({ text: r._id ?? "No reason given", count: r.count })), cost: cost[0]?.amount ?? 0, by: by?.name ?? "",
    };
  }

  async function receivers(campaignId: string, which: object, skip: number, limit: number): Promise<ReceiverRow[]> {
    const found = await Receiver.find({ campaignId, ...which }).sort({ repliedAt: -1, _id: 1 }).skip(skip).limit(limit)
      .populate<{ contactId: { _id: unknown; name: string; phone: string | null; city: string } | null }>("contactId", "name phone city").lean();
    return found.map((r) => ({
      contactId: String(r.contactId?._id ?? ""), name: r.contactId?.name ?? "Deleted contact", phone: r.contactId?.phone ?? null, city: r.contactId?.city ?? "",
      status: r.status, error: r.error ?? null, reply: r.reply, tapped: r.tapped, at: r.triedAt?.toISOString() ?? null,
    }));
  }
  return router;
}
