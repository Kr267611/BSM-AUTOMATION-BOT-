import type { Flow } from "../../../shared/flow.ts";
import { normalise } from "../../../shared/words.ts";

export type Strength = "exact" | "contains" | "firstOfDay";

/** The start box's output that a message sets off, or null when the bot does not start on it. */
export function matchStart(flow: Flow, text: string, ctx: { firstOfDay: boolean }): { output: string; strength: Strength } | null {
  const start = flow.boxes.find((b) => b.type === "start");
  if (!start) return null;
  const { match, rows } = start.data;
  if (match === "firstOfDay") return ctx.firstOfDay ? { output: "next", strength: "firstOfDay" } : null;
  const said = normalise(text);
  if (!said) return null;
  const row = rows.find((r) => r.words.some((w) => {
    const word = normalise(w);
    return word !== "" && (match === "exact" ? said === word : hasWords(said, word));
  }));
  return row ? { output: `row:${row.id}`, strength: match } : null;
}

/** Whole words only, so that "hi" is not found in "this". Both texts are already normalised. */
export function hasWords(text: string, words: string): boolean {
  return ` ${text} `.includes(` ${words} `);
}
