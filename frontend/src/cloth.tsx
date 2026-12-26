import type { CSSProperties } from "react";

/** Each answer has its own silk: the same one on the canvas, in the bot's swatch and in the week's cloth. */
export const silk = (index: number) => `var(--thread-${(index % 5) + 1})`;

export const UNDYED = "var(--undyed)";

/** Warp stripes, each as wide as its part. */
export function Stripes({ parts }: { parts: { colour: string; width: number }[] }) {
  return <>{parts.map((p, i) => <i key={i} style={{ "--colour": p.colour, flexGrow: p.width } as CSSProperties} />)}</>;
}

/** A piece of cloth cut with pinking shears, as in a mill's sample book. */
export function Swatch({ colours }: { colours: string[] }) {
  const threads = colours.length ? colours.slice(0, 10) : [UNDYED];
  return <div className="cloth swatch" style={{ clipPath: PINKED }} aria-hidden><Stripes parts={threads.map((colour) => ({ colour, width: 1 }))} /></div>;
}

const PINKED = pinked(20, 16);
function pinked(across: number, down: number): string {
  const top = Array.from({ length: across * 2 + 1 }, (_, i) => [(i * 50) / across, i % 2 ? 0 : 50 / down]);
  const side = Array.from({ length: down * 2 - 3 }, (_, i) => [i % 2 ? 100 : 100 - 50 / across, ((i + 2) * 50) / down]);
  const half = [...top, ...side] as [number, number][];
  return `polygon(${[...half, ...half.map(([x, y]) => [100 - x, 100 - y])].map(([x, y]) => `${x!.toFixed(2)}% ${y!.toFixed(2)}%`).join(", ")})`;
}
