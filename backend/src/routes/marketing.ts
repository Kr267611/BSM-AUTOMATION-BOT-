import { Router, type Response } from "express";
import { z } from "zod";
import { GROUPS, groupName, PER_DAY_LIMIT, VIEWS, type GroupKey, type MarketingParties, type View } from "../../../shared/marketing.ts";
import { CLOCK } from "../../../shared/schedule.ts";
import { HttpError, me, mayHere, read, requireAccess } from "../http.ts";
import { Contact } from "../models.ts";
import { record } from "../services/activity.ts";
import type { Deps } from "../services/conversation.ts";
import { changeParties, importMessages, importParties, marketingHome, partyRow, saveGroup, saveTimes, sendNow, stopNow, submitAll, switchSeries, viewQuery, viewSort } from "../services/marketing.ts";
import { search, visibleTo } from "./contacts.ts";

const PAGE = 50;
const Id = z.string().regex(/^[a-f0-9]{24}$/);
const GroupName = z.enum(GROUPS);
/** Strict, so that a wrong list of picked parties never turns into "all of them". */
const Which = z.strictObject({ view: z.enum(Object.keys(VIEWS) as [View, ...View[]]), group: GroupName.or(z.literal("")), q: z.string().max(100) });
const Party = z.object({ row: z.number().int(), phone: z.string().max(60), name: z.string().max(200).optional(), greeting: z.string().max(60).optional(), ok: z.boolean().optional(), group: GroupName.optional(), status: z.enum(["Hot", "Warm", "Cold", "Stop"]).optional() });
const MessagePart = z.object({
  messages: z.array(z.object({ name: z.string().min(1).max(512), text: z.string().min(1).max(4000), buttons: z.array(z.string().max(200)).max(20), footer: z.string().max(200), places: z.partialRecord(GroupName, z.number().positive()) })).min(1).max(100),
  about: z.partialRecord(GroupName, z.string().max(300)), perDay: z.number().int().min(1).max(PER_DAY_LIMIT).nullable(),
});
const Change = z.object({ ok: z.boolean().optional(), group: GroupName.optional(), engagement: z.enum(["Hot", "Warm", "Cold", ""]).optional(), greeting: z.string().trim().max(60).optional() });

const filterOf = (res: Response, { view, group, q }: z.infer<typeof Which>) => ({ $and: [visibleTo(res), viewQuery(view, (group || null) as GroupKey | null), search(q)] });

/** The page Marketing. */
export function marketingRoutes(deps: Deps) {
  const router = Router();
  router.use(requireAccess("campaigns"));
  const home = async (res: Response) => { res.json(await marketingHome(visibleTo(res), deps)); };
  const did = (res: Response, what: string) => record(me(res), what, "/marketing");

  router.get("/", async (_req, res) => home(res));

  router.post("/active", async (req, res) => {
    const { active } = read(z.object({ active: z.boolean() }), req.body);
    await switchSeries(active, deps);
    await did(res, `Switched marketing ${active ? "on" : "off"}`);
    await home(res);
  });
  router.post("/send", async (_req, res) => { await sendNow(deps); await did(res, "Started the marketing messages by hand"); await home(res); });
  router.post("/stop", async (_req, res) => { await stopNow(); await did(res, "Stopped the marketing messages that were going out"); await home(res); });

  router.put("/times", async (req, res) => {
    await saveTimes(read(z.object({ days: z.array(z.number().int().min(0).max(6)).min(1, "choose at least one day"), at: z.string().regex(CLOCK, "write a time such as 11:30"), perDay: z.number().int().min(1).max(PER_DAY_LIMIT) }), req.body), deps);
    await did(res, "Changed when marketing messages go out");
    await home(res);
  });

  router.put("/groups/:key", async (req, res) => {
    const key = read(GroupName, req.params.key);
    const { about, order } = read(z.object({ about: z.string().trim().max(300), order: z.array(Id).max(100) }), req.body);
    await saveGroup(key, about, order);
    await did(res, `Changed the marketing messages of ${groupName(key)}`);
    await home(res);
  });

  router.post("/submit", async (_req, res) => {
    const done = await submitAll(deps);
    if (done.submitted) await did(res, `Sent ${done.submitted} marketing messages to Meta for approval`);
    res.json(done);
  });

  /* The file, read in the browser. */
  router.post("/import/messages", async (req, res) => {
    if (!mayHere(res, "templates", "change")) throw new HttpError(403, "Your role does not allow changing templates, so the messages of this file cannot be added.");
    res.json(await importMessages(read(MessagePart, req.body)));
  });
  router.post("/import/parties", async (req, res) => {
    if (!mayHere(res, "contacts", "change")) throw new HttpError(403, "Your role does not allow adding contacts.");
    const { rows, first } = read(z.object({ rows: z.array(Party).min(1).max(500), first: z.boolean().default(true) }), req.body);
    const result = await importParties(rows, deps.now());
    if (first) await did(res, "Added parties to marketing");
    res.json(result);
  });

  router.get("/parties", async (req, res) => {
    const which = read(Which.extend({ page: z.coerce.number().int().min(0).default(0) }), req.query);
    const filter = filterOf(res, which);
    const [found, total] = await Promise.all([Contact.find(filter).sort(viewSort(which.view)).skip(which.page * PAGE).limit(PAGE + 1), Contact.countDocuments(filter)]);
    res.json({ items: found.slice(0, PAGE).map(partyRow), more: found.length > PAGE, total } satisfies MarketingParties);
  });

  /** The same change for the picked parties, or for all that a view shows. */
  router.post("/parties/change", async (req, res) => {
    const { who, change } = read(z.object({ who: z.strictObject({ ids: z.array(Id).min(1).max(500) }).or(Which), change: Change }), req.body);
    const done = await changeParties("ids" in who ? { $and: [visibleTo(res), { _id: { $in: who.ids } }] } : filterOf(res, who), change);
    if (change.ok !== undefined) await did(res, `Set the marketing permission of ${done} parties to ${change.ok ? "Yes" : "No"}`);
    res.json({ done });
  });
  return router;
}
