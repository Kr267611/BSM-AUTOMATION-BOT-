import { Router } from "express";
import type { Home } from "../../../shared/api.ts";
import { normalise } from "../../../shared/words.ts";
import { idOf, me, mayHere, seesAll } from "../http.ts";
import { Alert, Bot, Campaign, Complaint, Contact, Message, SheetRow } from "../models.ts";
import { rowsOfWords } from "../services/bots.ts";
import { countsOf } from "../services/campaigns.ts";
import type { Deps } from "../services/conversation.ts";
import { STUCK } from "../services/sheets.ts";
import { visibleTo } from "./contacts.ts";

const DAY = 24 * 3600_000;
const INDIA = 5.5 * 3600_000;

export function homeRoutes(deps: Deps) {
  const router = Router();

  router.get("/", async (_req, res) => {
    const user = me(res);
    const now = Date.now();
    const midnight = new Date(Math.floor((now + INDIA) / DAY) * DAY - INDIA);
    const visible = seesAll(res) ? null : await Contact.find(visibleTo(res)).distinct("_id");
    const mine = visible ? { contactId: { $in: visible } } : {};
    const mayOpen = (id: string) => !visible || visible.some((v) => String(v) === id);

    const count = (filter: object) => Message.countDocuments({ ...mine, at: { $gte: midnight }, ...filter });
    const [received, sent, failed, rows, taps, alerts, chats, complaints, running] = await Promise.all([
      count({ direction: "in" }),
      count({ direction: "out", status: { $in: ["sent", "delivered", "read"] } }),
      count({ direction: "out", status: "failed" }),
      rowsOfWords(),
      Message.aggregate<{ _id: string; count: number; people: unknown[] }>([
        { $match: { ...mine, direction: "in", kind: "button", at: { $gte: new Date(now - 7 * DAY) } } },
        { $group: { _id: "$text", count: { $sum: 1 }, people: { $addToSet: "$contactId" } } },
        { $sort: { count: -1, _id: 1 } },
        { $limit: 12 },
      ]),
      Alert.find({ userId: user._id, seenAt: null }).sort({ at: -1 }).limit(20).populate<{ contactId: { _id: unknown; name: string; phone: string | null } | null }>("contactId", "name phone"),
      Contact.countDocuments({ $and: [visibleTo(res), { handoverUntil: { $gt: new Date(now) } }] }),
      mayHere(res, "complaints") ? Complaint.countDocuments({ status: { $ne: "Closed" } }) : null,
      mayHere(res, "campaigns") ? Campaign.find({ status: "Running" }).sort({ startedAt: -1 }).limit(5) : [],
    ]);
    const counts = await countsOf(running.map((c) => c._id));

    let system: Home["system"] = null;
    if (mayHere(res, "connections")) {
      const [liveBots, stuckRows, example] = await Promise.all([Bot.countDocuments({ active: true }), SheetRow.countDocuments(STUCK), SheetRow.findOne(STUCK).sort({ at: -1 })]);
      system = { liveBots, sendingReady: deps.sender.ready, stuckRows, stuckReason: example?.error ?? null };
    }
    const home: Home = {
      today: { received, sent, failed },
      taps: taps.map((t) => ({ text: t._id, count: t.count, people: t.people.length, row: rows.get(normalise(t._id)) ?? null })),
      alerts: alerts.map((a) => ({ id: String(a._id), text: a.text, contactId: a.contactId && mayOpen(String(a.contactId._id)) ? String(a.contactId._id) : null, contactName: a.contactId?.name || a.contactId?.phone || "Unknown", at: a.at.toISOString() })),
      waiting: { chats, complaints },
      campaigns: running.map((c) => { const n = counts.get(String(c._id)); return { id: String(c._id), name: c.name, done: (n?.total ?? 0) - (n?.waiting ?? 0), total: n?.total ?? 0 }; }),
      system,
    };
    res.json(home);
  });

  router.post("/alerts/:id/seen", async (req, res) => {
    await Alert.updateOne({ _id: idOf(req), userId: me(res)._id }, { seenAt: new Date() });
    res.json({});
  });
  return router;
}
