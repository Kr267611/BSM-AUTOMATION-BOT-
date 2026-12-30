import type { CSSProperties } from "react";

/** Each answer has its own colour: the same one on the canvas and in the list of bots. */
export const silk = (index: number) => `var(--thread-${(index % 5) + 1})`;

export const UNDYED = "var(--undyed)";

/** Stripes, each as wide as its part. */
export function Stripes({ parts }: { parts: { colour: string; width: number }[] }) {
  return <>{parts.map((p, i) => <i key={i} style={{ "--colour": p.colour, flexGrow: p.width } as CSSProperties} />)}</>;
}
