import type { BotFull, BotRow } from "../../../shared/api.ts";
import { newBoxData, validateFlow, type Flow } from "../../../shared/flow.ts";
import { normalise } from "../../../shared/words.ts";
import { HttpError } from "../http.ts";
import { Bot, Session, type BotDoc, type UserDoc } from "../models.ts";

const startOf = (flow: Flow) => flow.boxes.find((b) => b.type === "start");
const rowsOf = (flow: Flow) => startOf(flow)?.data.rows.map((r) => r.words.filter((w) => w.trim())) ?? [];
const wordsOf = (flow: Flow) => rowsOf(flow).flat();

export const botRow = (b: BotDoc): BotRow => ({
  id: String(b._id), name: b.name, active: b.active, match: startOf(b.flow)?.data.match ?? "exact", starts: rowsOf(b.flow),
  uses: [...new Set(b.flow.boxes.map((x) => x.type))].filter((t) => t !== "start"),
  errors: validateFlow(b.flow).filter((p) => p.level === "error").length, updatedAt: b.updatedAt.toISOString(),
});
export const botFull = (b: BotDoc): BotFull => ({ id: String(b._id), name: b.name, active: b.active, flow: b.flow, version: b.version });

export async function findBot(id: string): Promise<BotDoc> {
  const bot = await Bot.findById(id);
  if (!bot) throw new HttpError(404, "This bot no longer exists.");
  return bot;
}

/** The start row of every word, so that a button can have the same colour everywhere. Bots that are on come first. */
export async function rowsOfWords(): Promise<Map<string, number>> {
  const rows = new Map<string, number>();
  for (const bot of await Bot.find().sort({ active: -1, updatedAt: -1 })) {
    rowsOf(bot.flow).forEach((words, row) => { for (const w of words.map(normalise)) if (!rows.has(w)) rows.set(w, row); });
  }
  return rows;
}

export function emptyFlow(): Flow {
  return {
    boxes: [{ id: "start", no: 1, type: "start", position: { x: 80, y: 160 }, data: { ...newBoxData("start"), rows: [{ id: "r1", words: [] }] } }],
    lines: [],
  };
}

export async function saveBot(id: string, change: { name: string; flow: Flow; version: number }, by: UserDoc): Promise<BotDoc> {
  const bot = await findBot(id);
  if (bot.active) await assertCanBeLive(id, change.flow);
  const saved = await Bot.findOneAndUpdate(
    { _id: id, version: change.version, active: bot.active },
    { $set: { name: change.name, flow: change.flow, updatedBy: by._id }, $inc: { version: 1 } },
    { returnDocument: "after" },
  );
  if (!saved) throw new HttpError(409, "Someone else changed this bot while you had it open. Open it again to see their version.");
  return saved;
}

export async function setLive(id: string, active: boolean): Promise<BotDoc> {
  const bot = await findBot(id);
  if (active) await assertCanBeLive(id, bot.flow);
  bot.active = active;
  await bot.save();
  if (!active) await Session.deleteMany({ botId: id });
  return bot;
}

async function assertCanBeLive(id: string, flow: Flow) {
  const problems = validateFlow(flow).filter((p) => p.level === "error");
  if (problems.length) throw new HttpError(422, `Fix ${problems.length === 1 ? "one problem" : `${problems.length} problems`} before this bot can be on.`, { problems });

  const mine = startOf(flow)!.data;
  for (const other of await Bot.find({ active: true, _id: { $ne: id } })) {
    const theirs = startOf(other.flow)?.data;
    if (theirs?.match !== mine.match) continue;
    if (mine.match === "firstOfDay") throw new HttpError(409, `"${other.name}" already answers the first message of the day. Switch it off first.`);
    const taken = new Set(wordsOf(other.flow).map(normalise));
    const clash = mine.match === "exact" && wordsOf(flow).find((w) => taken.has(normalise(w)));
    if (clash) throw new HttpError(409, `"${clash}" already starts the bot "${other.name}". Use another word, or switch that bot off.`);
  }
}
