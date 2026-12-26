import type { BotStats } from "../../../shared/api.ts";
import { Bot, Message } from "../models.ts";
import { midnight, perDay } from "./days.ts";

type Row = { _id: unknown; replies: number; failed: number; people: unknown[] };

const FAILED = { $eq: ["$status", "failed"] };

/** What the bots did in the last `days` days. */
export async function botStats(days: number): Promise<BotStats> {
  const at = { $gte: midnight(days - 1) };
  const byBot = { direction: "out", botId: { $type: "objectId" } };
  const [rows, perDays, taps, bots] = await Promise.all([
    Message.aggregate<Row>([
      { $match: { ...byBot, at } },
      { $group: { _id: "$botId", replies: { $sum: { $cond: [FAILED, 0, 1] } }, failed: { $sum: { $cond: [FAILED, 1, 0] } }, people: { $addToSet: "$contactId" } } },
      { $sort: { replies: -1, _id: 1 } },
    ]),
    perDay(Message, days, "at", { ...byBot, status: { $ne: "failed" } }),
    Message.aggregate<{ _id: string; count: number; people: unknown[] }>([
      { $match: { direction: "in", kind: "button", at } },
      { $group: { _id: "$text", count: { $sum: 1 }, people: { $addToSet: "$contactId" } } },
      { $sort: { count: -1, _id: 1 } }, { $limit: 20 },
    ]),
    Bot.find().select("name active").sort({ updatedAt: -1 }).lean(),
  ]);
  const known = new Map(bots.map((b) => [String(b._id), b]));
  const used = new Set(rows.map((r) => String(r._id)));
  const row = (id: string, r?: Row) => ({
    id, name: known.get(id)?.name ?? "Deleted bot", active: known.get(id)?.active ?? null, replies: r?.replies ?? 0, people: r?.people.length ?? 0, failed: r?.failed ?? 0,
  });
  return {
    replies: rows.reduce((n, r) => n + r.replies, 0), failed: rows.reduce((n, r) => n + r.failed, 0), people: new Set(rows.flatMap((r) => r.people.map(String))).size, days: perDays,
    bots: [...rows.map((r) => row(String(r._id), r)), ...bots.map((b) => String(b._id)).filter((id) => !used.has(id)).map((id) => row(id))],
    taps: taps.map((t) => ({ text: t._id, count: t.count, people: t.people.length })),
  };
}
