import type { Box, BoxData, BoxType, Flow, Line } from "../../shared/flow.ts";
import { newBoxData } from "../../shared/flow.ts";

let no = 0;

/** A box with sensible defaults; `data` overrides them. */
export function box<T extends BoxType>(id: string, type: T, data: Partial<BoxData[T]> = {}): Box {
  return { id, no: ++no, type, position: { x: 0, y: 0 }, data: { ...newBoxData(type), ...data } } as unknown as Box;
}

/** Lines written as "from:output>to"; no output means `next`. */
export function lines(...defs: string[]): Line[] {
  return defs.map((def, i) => {
    const [from, target] = def.split(">");
    const cut = from!.indexOf("/");
    const source = cut < 0 ? from! : from!.slice(0, cut);
    const sourceHandle = cut < 0 ? "next" : from!.slice(cut + 1);
    return { id: `l${i}`, source, sourceHandle, target: target! };
  });
}

export function start(...words: string[]): Box {
  return box("start", "start", { match: "exact", rows: words.map((w, i) => ({ id: `r${i + 1}`, words: [w] })) });
}

export function flow(boxes: Box[], ...defs: string[]): Flow {
  return { boxes, lines: lines(...defs) };
}
