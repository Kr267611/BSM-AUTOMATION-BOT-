import { Router } from "express";
import { z } from "zod";
import { MESSAGE_KINDS, type ActivityRow, type MessageKind, type Rates } from "../../../shared/api.ts";
import { me, read, requireAccess } from "../http.ts";
import { Activity } from "../models.ts";
import { record } from "../services/activity.ts";
import { costsSince, saveRates } from "../services/costs.ts";

const PAGE = 100;

export const costRoutes = Router();
costRoutes.use(requireAccess("costs"));

costRoutes.get("/", async (req, res) => {
  const { days } = read(z.object({ days: z.coerce.number().int().min(1).max(400).default(30) }), req.query);
  res.json(await costsSince(new Date(Date.now() - days * 24 * 3600_000)));
});

const price = z.number().min(0).max(100);
costRoutes.put("/rates", async (req, res) => {
  await saveRates(read(z.object(Object.fromEntries(Object.keys(MESSAGE_KINDS).map((k) => [k, price])) as Record<MessageKind, typeof price>), req.body) as Rates);
  await record(me(res), "Changed the message rates", "/costs");
  res.json({});
});

export const activityRoutes = Router();
activityRoutes.get("/", requireAccess("activity"), async (req, res) => {
  const { page } = read(z.object({ page: z.coerce.number().int().min(0).default(0) }), req.query);
  const found = await Activity.find().sort({ at: -1, _id: -1 }).skip(page * PAGE).limit(PAGE + 1).lean();
  res.json({ items: found.slice(0, PAGE).map((a): ActivityRow => ({ id: String(a._id), who: a.who, text: a.text, path: a.path ?? null, at: a.at.toISOString() })), more: found.length > PAGE });
});
