import type { Flow } from "../../../shared/flow.ts";
import { matchStart, type Strength } from "./match.ts";
import { isAnswer, type Said, type State } from "./run.ts";

export type Next = { kind: "resume" } | { kind: "start"; botId: string; output: string } | { kind: "none" };

const ORDER: Strength[] = ["exact", "contains", "firstOfDay"];

/** Decides what a message sets off. `bots` are the live ones, oldest first. */
export function pickNext(
  bots: { id: string; flow: Flow }[],
  current: { botId: string; state: State } | null,
  input: Said,
  ctx: { firstOfDay: boolean; handedOver: boolean },
): Next {
  const found = bots
    .map((b) => ({ botId: b.id, match: matchStart(b.flow, input.text, ctx) }))
    .filter((m) => m.match !== null && (!ctx.handedOver || m.match.strength === "exact"))
    .sort((a, b) => ORDER.indexOf(a.match!.strength) - ORDER.indexOf(b.match!.strength))[0];
  const start = found ? { kind: "start" as const, botId: found.botId, output: found.match!.output } : null;

  const waiting = current && bots.find((b) => b.id === current.botId);
  if (waiting && !(start && found!.match!.strength === "exact" && !isAnswer(waiting.flow, current.state, input))) return { kind: "resume" };
  return start ?? { kind: "none" };
}
