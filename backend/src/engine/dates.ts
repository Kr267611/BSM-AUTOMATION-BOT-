/** Dates as people and other programs write them. A time without a zone is Indian time. */
import type { BoxData, DateStyle } from "../../../shared/flow.ts";
import { clockOn } from "../../../shared/schedule.ts";

const INDIA = 5.5 * 3600_000;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const CLOCK = String.raw`(?:(?:,|\sat)?[T\s]+(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*([ap]m)?)?`;
const ISO = new RegExp(String.raw`^(\d{4})-(\d{1,2})-(\d{1,2})${CLOCK}\s*(Z|[+-]\d{2}:?\d{2})?$`, "i");
const NUMBERS = new RegExp(String.raw`^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})${CLOCK}$`, "i");
const WORDS = new RegExp(String.raw`^(\d{1,2})[\s-]+([a-z]{3,9})\.?,?[\s-]+(\d{4})${CLOCK}$`, "i");

/** Reads 2026-12-31, 31/12/2026 and 31 Dec 2026, each with or without a time. Null when it is none of them. */
export function readDate(text: string): Date | null {
  const t = text.trim();
  let m = ISO.exec(t);
  if (m) return moment(+m[1]!, +m[2]!, +m[3]!, m[4], m[5], m[6], m[7]);
  m = NUMBERS.exec(t);
  if (m) return moment(+m[3]!.padStart(4, "20"), +m[2]!, +m[1]!, m[4], m[5], m[6]);
  m = WORDS.exec(t);
  return m ? moment(+m[3]!, MONTHS.indexOf(m[2]!.slice(0, 3).toLowerCase()) + 1, +m[1]!, m[4], m[5], m[6]) : null;
}

function moment(year: number, month: number, day: number, hour = "0", minute = "0", half?: string, zone?: string): Date | null {
  const hours = half ? (Number(hour) % 12) + (half.toLowerCase() === "pm" ? 12 : 0) : Number(hour);
  const at = new Date(Date.UTC(year, month - 1, day, hours, Number(minute)));
  // Turns away 31 February and 25:00, which JavaScript would move to another day.
  if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day || hours > 23 || Number(minute) > 59) return null;
  if (!zone) return new Date(at.getTime() - INDIA);
  if (/z/i.test(zone)) return at;
  const [, sign, h, min] = /^([+-])(\d{2}):?(\d{2})$/.exec(zone)!;
  return new Date(at.getTime() - (sign === "-" ? -1 : 1) * (Number(h) * 60 + Number(min)) * 60_000);
}

export function shiftDate(from: Date, { way, amount, unit }: Pick<BoxData["date"], "way" | "amount" | "unit">): Date {
  const n = way === "after" ? amount : -amount;
  if (unit !== "months") return new Date(from.getTime() + n * { minutes: 60_000, hours: 3600_000, days: 24 * 3600_000 }[unit]);
  const at = new Date(from.getTime() + INDIA);
  const day = at.getUTCDate();
  at.setUTCDate(1);
  at.setUTCMonth(at.getUTCMonth() + n);
  // One month after 31 January is the last day of February.
  at.setUTCDate(Math.min(day, new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0)).getUTCDate()));
  return new Date(at.getTime() - INDIA);
}

/** When a "Wait" box ends. `until`: its date, with the values put in. */
export function endOfWait({ how, amount, unit, at }: BoxData["wait"], until: string, now: Date): Date {
  const end = how === "for" ? shiftDate(now, { way: "after", amount, unit }) : readDate(until);
  if (!end) throw new Error(`"${until}" is not a date that can be read`);
  return at && (how === "until" || unit === "days" || unit === "months") ? clockOn(end, at) : end;
}

export const inIndia = (at: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...options }).format(at);
const DAY = { day: "numeric", month: "short", year: "numeric" } as const;
const TIME = { hour: "numeric", minute: "2-digit", hour12: true } as const;
export const dayText = (at: Date) => inIndia(at, DAY);
export const timeText = (at: Date) => inIndia(at, TIME);

export function writeDate(at: Date, style: DateStyle): string {
  switch (style) {
    case "day": return dayText(at);
    case "dayTime": return `${dayText(at)}, ${timeText(at)}`;
    case "numbers": return inIndia(at, { day: "2-digit", month: "2-digit", year: "numeric" });
    case "iso": return new Date(at.getTime() + INDIA).toISOString().slice(0, 10);
  }
}
