/** Compares values as people write them: numbers, dates, phone numbers and words. */
import { phoneFrom } from "../../../shared/contacts.ts";
import type { Condition, RuleOp } from "../../../shared/flow.ts";
import { columnWords, normalise } from "../../../shared/words.ts";
import { readDate } from "./dates.ts";
import { hasWords } from "./match.ts";

/** "₹1,200", "45%" and "-20" as numbers; NaN for anything that is none. */
const numberIn = (text: string) => (/\d/.test(text) ? Number(text.replace(/[,₹%\s]/g, "")) : NaN);
const dateIn = (text: string) => readDate(text)?.getTime() ?? NaN;

/** How far `a` is above `b`, as numbers or as dates. NaN when they cannot be compared. */
function above(a: string, b: string): number {
  const numbers = numberIn(a) - numberIn(b);
  return Number.isNaN(numbers) ? dateIn(a) - dateIn(b) : numbers;
}
function same(a: string, b: string): boolean {
  const phone = phoneFrom(a);
  if (phone && phone === phoneFrom(b)) return true;
  const gap = above(a, b);
  return Number.isNaN(gap) ? normalise(a) === normalise(b) : gap === 0;
}

export function fits({ op, a, b }: { op: RuleOp; a: string; b: string }, raw: string): boolean {
  const value = raw.trim();
  switch (op) {
    case "empty": return value === "";
    case "filled": return value !== "";
    case "equals": return value !== "" && same(value, a);
    case "not": return !same(value, a);
    case "contains": return value !== "" && hasWords(normalise(value), normalise(a));
    case "between": return (above(value, a) >= 0 && above(value, b) <= 0) || (above(value, b) >= 0 && above(value, a) <= 0);
    case "atLeast": return above(value, a) >= 0;
    case "atMost": return above(value, a) <= 0;
  }
}

/** `no`: the row's number in the sheet. */
export type FoundRow = { no: number; words: Record<string, string> };

/** The rows of a tab that fit every condition, with their cells as {{words}}. The first row holds the headings. */
export function rowsThatFit([heads = [], ...rows]: string[][], tab: string, where: Omit<Condition, "id">[]): FoundRow[] {
  const words = columnWords(heads);
  const columns = where.map((w) => {
    const at = heads.findIndex((h) => normalise(h) === normalise(w.column));
    if (at < 0) throw new Error(`"${tab}" has no column "${w.column}" in its first row`);
    for (const text of w.op === "between" ? [w.a, w.b] : w.op === "atLeast" || w.op === "atMost" ? [w.a] : []) {
      if (Number.isNaN(numberIn(text)) && Number.isNaN(dateIn(text))) throw new Error(`"${w.column}" is compared with "${text}", which is not a number or a date`);
    }
    return at;
  });
  return rows.flatMap((cells, i) => {
    if (!cells.some((c) => c.trim()) || !where.every((w, x) => fits(w, cells[columns[x]!] ?? ""))) return [];
    return [{ no: i + 2, words: Object.fromEntries(words.flatMap((word, x) => (word ? [[word, (cells[x] ?? "").trim().slice(0, 2000)]] : []))) }];
  });
}
