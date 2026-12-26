import type { Model } from "mongoose";
import { z } from "zod";
import type { Days } from "../../../shared/api.ts";

const DAY = 24 * 3600_000;
const INDIA = 5.5 * 3600_000;

/** `?days=` of the dashboard and the analytics. */
export const Period = z.object({ days: z.coerce.number().int().min(1).max(365).default(30) });

/** Midnight in India, `ago` days before today. */
export const midnight = (ago = 0) => new Date(Math.floor((Date.now() + INDIA) / DAY) * DAY - INDIA - ago * DAY);

/** How many there were on each of the last `days` days, today included. */
export async function perDay(model: Model<any>, days: number, dateField: string, match: object): Promise<Days> {
  const from = midnight(days - 1);
  const found = await model.aggregate<{ _id: string; count: number }>([
    { $match: { $and: [match, { [dateField]: { $gte: from } }] } },
    { $group: { _id: { $dateToString: { format: "%Y-%m-%d", date: `$${dateField}`, timezone: "Asia/Kolkata" } }, count: { $sum: 1 } } },
  ]);
  const counts = new Map(found.map((f) => [f._id, f.count]));
  return Array.from({ length: days }, (_, i) => {
    const day = new Date(from.getTime() + i * DAY + INDIA).toISOString().slice(0, 10);
    return { day, count: counts.get(day) ?? 0 };
  });
}
