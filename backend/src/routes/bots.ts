import { Router } from "express";
import { z } from "zod";
import { testStep } from "../engine/testPhone.ts";
import { FlowSchema } from "../flowSchema.ts";
import { idOf, me, read, requireRole } from "../http.ts";
import { Bot, Session } from "../models.ts";
import { botFull, botRow, emptyFlow, findBot, saveBot, setLive } from "../services/bots.ts";

const Name = z.string().trim().min(1, "give the bot a name").max(100);
const values = z.record(z.string(), z.string());

export const botRoutes = Router();
botRoutes.use(requireRole("Admin", "MIS"));

botRoutes.get("/", async (_req, res) => { res.json((await Bot.find().sort({ updatedAt: -1 })).map(botRow)); });

botRoutes.post("/", async (req, res) => {
  const { name } = read(z.object({ name: Name }), req.body);
  res.status(201).json(botFull(await Bot.create({ name, flow: emptyFlow(), updatedBy: me(res)._id })));
});

botRoutes.post("/test", async (req, res) => {
  const body = read(z.object({
    flow: FlowSchema,
    state: z.object({ boxId: z.string(), tries: z.number(), vars: values, waitMinutes: z.number().nullable() }).nullable(),
    contact: values,
    input: z.union([
      z.object({ kind: z.literal("noInput") }),
      z.object({ kind: z.enum(["text", "button", "media"]), text: z.string().max(4096), replyId: z.string().optional() }),
    ]),
    firstOfDay: z.boolean(),
  }), req.body);
  res.json(await testStep(body));
});

botRoutes.get("/:id", async (req, res) => { res.json(botFull(await findBot(idOf(req)))); });

botRoutes.put("/:id", async (req, res) => {
  const change = read(z.object({ name: Name, flow: FlowSchema, version: z.number().int() }), req.body);
  res.json(botFull(await saveBot(idOf(req), change, me(res))));
});

botRoutes.post("/:id/active", async (req, res) => {
  const { active } = read(z.object({ active: z.boolean() }), req.body);
  res.json(botFull(await setLive(idOf(req), active)));
});

botRoutes.post("/:id/copy", async (req, res) => {
  const bot = await findBot(idOf(req));
  res.status(201).json(botFull(await Bot.create({ name: `${bot.name.slice(0, 90)} (copy)`, flow: bot.flow, updatedBy: me(res)._id })));
});

botRoutes.delete("/:id", async (req, res) => {
  const bot = await findBot(idOf(req));
  await bot.deleteOne();
  await Session.deleteMany({ botId: bot._id });
  res.status(204).end();
});
