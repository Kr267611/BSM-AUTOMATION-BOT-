import type { ReactNode } from "react";

/** The thread runs through once the service is set up, and is cut until then. */
export function Service({ name, about, on, colour, children }: { name: string; about: string; on: boolean; colour: string; children: ReactNode }) {
  return (
    <section className="service">
      <div className="service-about">
        <h2>{name}</h2>
        <p className="muted">{about}</p>
        <p className="service-state">
          <svg viewBox="0 0 96 24" width={96} height={24} style={{ color: on ? colour : "var(--thread-off)" }} aria-hidden>
            <path d={on ? "M10 12H86" : "M10 12C24 12 28 20 38 19M58 19C68 20 72 12 86 12"} />
            <circle cx={8} cy={12} r={6} /><circle cx={88} cy={12} r={6} />
          </svg>
          <strong className={on ? "good" : ""}>{on ? "Set up" : "Not set up"}</strong>
        </p>
      </div>
      <div className="service-how">{children}</div>
    </section>
  );
}
