import { Router } from "express";
import { z } from "zod";
import { testStep } from "../engine/testPhone.ts";
import { flowOf } from "../flowSchema.ts";
import { idOf, me, read, requireAccess } from "../http.ts";
import { Bot, Session } from "../models.ts";
import { record } from "../services/activity.ts";
import { botFull, botRow, emptyFlow, findBot, saveBot, setLive } from "../services/bots.ts";
import { botStats } from "../services/botStats.ts";
import { Period } from "../services/days.ts";
import { complaintFlow, welcomeFlow } from "../starters.ts";

const Name = z.string().trim().min(1, "give the bot a name").max(100);
const values = z.record(z.string(), z.string());

export const botRoutes = Router();
// Whoever may only look can test too, so this comes first.
botRoutes.post("/test", requireAccess("bots", "see"), async (req, res) => {
  const body = read(z.object({
    flow: flowOf("bot"),
    state: z.object({ boxId: z.string(), tries: z.number(), vars: values, waitMinutes: z.number().nullable() }).nullable(),
    contact: values,
    input: z.union([
      z.object({ kind: z.literal("noInput") }),
      z.object({ kind: z.enum(["text", "button", "media"]), text: z.string().max(4096), replyId: z.string().optional(), link: z.string().max(500).optional() }),
    ]),
    firstOfDay: z.boolean(),
  }), req.body);
  res.json(await testStep(body));
});

botRoutes.use(requireAccess("bots"));

botRoutes.get("/", async (_req, res) => { res.json((await Bot.find().sort({ updatedAt: -1 })).map(botRow)); });

botRoutes.post("/", async (req, res) => {
  const { name, start } = read(z.object({ name: Name, start: z.enum(["empty", "welcome", "complaints"]).default("empty") }), req.body);
  const flow = start === "empty" ? emptyFlow() : (start === "welcome" ? welcomeFlow : complaintFlow)(String(me(res)._id));
  res.status(201).json(botFull(await Bot.create({ name, flow, updatedBy: me(res)._id })));
});

botRoutes.get("/analytics", async (req, res) => { res.json(await botStats(read(Period, req.query).days)); });

botRoutes.get("/:id", async (req, res) => { res.json(botFull(await findBot(idOf(req)))); });

botRoutes.put("/:id", async (req, res) => {
  const change = read(z.object({ name: Name, flow: flowOf("bot"), version: z.number().int() }), req.body);
  const bot = await saveBot(idOf(req), change, me(res));
  if (bot.active) await record(me(res), `Changed the bot ${bot.name} while it is on`, `/bots/${bot._id}`);
  res.json(botFull(bot));
});

botRoutes.post("/:id/active", async (req, res) => {
  const { active } = read(z.object({ active: z.boolean() }), req.body);
  const bot = await setLive(idOf(req), active);
  await record(me(res), `Switched the bot ${bot.name} ${active ? "on" : "off"}`, `/bots/${bot._id}`);
  res.json(botFull(bot));
});

botRoutes.post("/:id/copy", async (req, res) => {
  const bot = await findBot(idOf(req));
  res.status(201).json(botFull(await Bot.create({ name: `${bot.name.slice(0, 90)} (copy)`, flow: bot.flow, updatedBy: me(res)._id })));
});

botRoutes.delete("/:id", async (req, res) => {
  const bot = await findBot(idOf(req));
  await bot.deleteOne();
  await Session.deleteMany({ botId: bot._id });
  await record(me(res), `Deleted the bot ${bot.name}`, "/bots");
  res.status(204).end();
});
