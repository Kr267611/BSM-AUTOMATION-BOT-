import type { Costs, MessageKind, Rates } from "../../../shared/api.ts";
import { Campaign, Message, Setting } from "../models.ts";

/** Rupees per message, before GST. Meta changes them, so Costs lets the team set them. */
export const START_RATES: Rates = { marketing: 0.8631, marketing_lite: 0.8631, utility: 0.115, authentication: 0.115, service: 0.115 };

export async function ratesNow(): Promise<Rates> {
  return { ...START_RATES, ...(await Setting.findById("rates").lean())?.value };
}

export async function saveRates(rates: Rates) {
  await Setting.replaceOne({ _id: "rates" }, { value: rates }, { upsert: true });
}

export async function priceOf(billing: { kind: string; charged: boolean }): Promise<number> {
  return billing.charged ? (await ratesNow())[billing.kind as MessageKind] ?? 0 : 0;
}

export async function costsSince(from: Date): Promise<Costs> {
  const match = { $match: { direction: "out", cost: { $ne: null }, at: { $gte: from } } };
  const [rates, kinds, campaigns] = await Promise.all([
    ratesNow(),
    Message.aggregate<{ _id: string; charged: number; free: number; amount: number }>([
      match,
      { $group: { _id: "$billedAs", charged: { $sum: { $cond: [{ $gt: ["$cost", 0] }, 1, 0] } }, free: { $sum: { $cond: [{ $gt: ["$cost", 0] }, 0, 1] } }, amount: { $sum: "$cost" } } },
      { $sort: { amount: -1, _id: 1 } },
    ]),
    Message.aggregate<{ _id: unknown; count: number; amount: number }>([
      { $match: { ...match.$match, campaignId: { $type: "objectId" } } },
      { $group: { _id: "$campaignId", count: { $sum: 1 }, amount: { $sum: "$cost" } } },
      { $sort: { amount: -1 } }, { $limit: 20 },
    ]),
  ]);
  const names = new Map((await Campaign.find({ _id: { $in: campaigns.map((c) => c._id) } }).select("name").lean()).map((c) => [String(c._id), c.name]));
  return {
    rates, total: kinds.reduce((n, k) => n + k.amount, 0),
    kinds: kinds.map((k) => ({ kind: k._id, charged: k.charged, free: k.free, amount: k.amount })),
    campaigns: campaigns.map((c) => ({ id: String(c._id), name: names.get(String(c._id)) ?? "Deleted campaign", count: c.count, amount: c.amount })),
  };
}
