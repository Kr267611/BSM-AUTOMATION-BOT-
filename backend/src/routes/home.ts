import { Router } from "express";
import type { Home, Overview } from "../../../shared/api.ts";
import { normalise } from "../../../shared/words.ts";
import { idOf, me, mayHere, read, seesAll } from "../http.ts";
import { Alert, Bot, Campaign, Complaint, Connection, Contact, Message, SheetRow } from "../models.ts";
import { rowsOfWords } from "../services/bots.ts";
import { countsOf } from "../services/campaigns.ts";
import type { Deps } from "../services/conversation.ts";
import { midnight, perDay, Period } from "../services/days.ts";
import { STUCK } from "../services/sheets.ts";
import { visibleTo } from "./contacts.ts";

const WEEK = 7 * 24 * 3600_000;

export function homeRoutes(deps: Deps) {
  const router = Router();

  router.get("/", async (_req, res) => {
    const user = me(res);
    const now = Date.now();
    const visible = seesAll(res) ? null : await Contact.find(visibleTo(res)).distinct("_id");
    const mine = visible ? { contactId: { $in: visible } } : {};
    const mayOpen = (id: string) => !visible || visible.some((v) => String(v) === id);

    const count = (filter: object) => Message.countDocuments({ ...mine, at: { $gte: midnight() }, ...filter });
    const [received, sent, failed, rows, taps, alerts, chats, complaints, running] = await Promise.all([
      count({ direction: "in" }),
      count({ direction: "out", status: { $in: ["sent", "delivered", "read"] } }),
      count({ direction: "out", status: "failed" }),
      rowsOfWords(),
      Message.aggregate<{ _id: string; count: number; people: unknown[] }>([
        { $match: { ...mine, direction: "in", kind: "button", at: { $gte: new Date(now - WEEK) } } },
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
      const [liveBots, stuckRows, example, broken, whatsapp] = await Promise.all([Bot.countDocuments({ active: true }), SheetRow.countDocuments(STUCK), SheetRow.findOne(STUCK).sort({ at: -1 }), Connection.find({ state: "failed" }).sort({ name: 1 }).lean(),
        Connection.findOne({ kind: "whatsapp", state: "working" }).lean()]);
      const { silent, ends } = whatsapp?.details ?? {};
      system = { liveBots, sendingReady: deps.sender.ready, stuckRows, stuckReason: example?.error ?? null, broken: broken.map((c) => ({ name: c.name, error: c.error ?? "" })),
        silent: silent || null, tokenEnds: ends && +new Date(ends) - now < WEEK ? ends : null };
    }
    const home: Home = {
      today: { received, sent, failed },
      taps: taps.map((t) => ({ text: t._id, count: t.count, people: t.people.length, row: rows.get(normalise(t._id)) ?? null })),
      alerts: alerts.map((a) => ({ id: String(a._id), text: a.text, contactId: a.contactId && mayOpen(String(a.contactId._id)) ? String(a.contactId._id) : null, contactName: a.contactId?.name || a.contactId?.phone || (a.populated("contactId") ? "Unknown" : "Automations"), at: a.at.toISOString() })),
      waiting: { chats, complaints },
      campaigns: running.map((c) => { const n = counts.get(String(c._id)); return { id: String(c._id), name: c.name, done: (n?.total ?? 0) - (n?.waiting ?? 0), total: n?.total ?? 0 }; }),
      system,
    };
    res.json(home);
  });

  router.get("/overview", async (req, res) => {
    const { days } = read(Period, req.query);
    const reached = (...statuses: string[]) => ({ $sum: { $cond: [{ $in: ["$status", statuses] }, 1, 0] } });
    const [contacts, campaigns] = await Promise.all([
      mayHere(res, "contacts") ? Promise.all([perDay(Contact, days, "createdAt", visibleTo(res)), Contact.countDocuments(visibleTo(res))]) : null,
      mayHere(res, "campaigns") ? Message.aggregate<{ ids: unknown[]; sent: number; delivered: number; read: number }>([
        { $match: { campaignId: { $type: "objectId" }, at: { $gte: midnight(days - 1) } } },
        { $group: { _id: null, ids: { $addToSet: "$campaignId" }, sent: reached("sent", "delivered", "read"), delivered: reached("delivered", "read"), read: reached("read") } },
      ]) : null,
    ]);
    const c = campaigns?.[0];
    res.json({
      contacts: contacts && { days: contacts[0], total: contacts[1] },
      campaigns: campaigns && { count: c?.ids.length ?? 0, sent: c?.sent ?? 0, delivered: c?.delivered ?? 0, read: c?.read ?? 0 },
    } satisfies Overview);
  });

  router.post("/alerts/:id/seen", async (req, res) => {
    await Alert.updateOne({ _id: idOf(req), userId: me(res)._id }, { seenAt: new Date() });
    res.json({});
  });
  return router;
}
