import { useCallback, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from "react";
import { Check, Copy, User, X } from "lucide-react";
import { silk } from "./cloth.tsx";

export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong.");

/** Loads something when the page opens and whenever `load` changes. Keeps the old data on screen while reloading. */
export function useLoad<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    const run = ++latest.current;
    try {
      const result = await load();
      if (run === latest.current) { setData(result); setError(null); }
    } catch (e) {
      if (run === latest.current) setError(messageOf(e));
    }
  }, [load]);
  useEffect(() => { void reload(); return () => { latest.current++; }; }, [reload]);
  return { data, error, reload, setData };
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { look?: "main" | "plain" | "quiet" | "danger"; busy?: boolean };

export function Button({ look = "plain", busy, className = "", children, ...rest }: ButtonProps) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy} aria-busy={busy || undefined} className={`btn btn-${look} ${className}`}>
      {children}
    </button>
  );
}

export function IconButton({ label, children, className = "", ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return <button type="button" title={label} aria-label={label} {...rest} className={`icon-btn ${className}`}>{children}</button>;
}

export function Toggle({ on, label, busy, onChange }: { on: boolean; label: string; busy?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} disabled={busy} className="toggle" onClick={() => onChange(!on)}>
      <span />
    </button>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

export function ErrorNote({ children, retry }: { children: ReactNode; retry?: () => void }) {
  return (
    <div className="note note-error" role="alert">
      <span>{children}</span>
      {retry && <Button look="quiet" onClick={retry}>Try again</Button>}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="empty"><h2>{title}</h2>{children}</div>;
}

export function Loading() {
  return <p className="loading" role="status">Loading…</p>;
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => { ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} aria-labelledby={id} onClose={onClose}>
      <header><h2 id={id}>{title}</h2><IconButton label="Close" onClick={() => ref.current?.close()}><X size={18} /></IconButton></header>
      {children}
    </dialog>
  );
}

/** The first letters of a name, always on the same colour for the same name. */
export function Initials({ name }: { name: string }) {
  const letters = name.trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? "").join("").toUpperCase();
  const sum = [...name].reduce((n, c) => n + c.codePointAt(0)!, 0);
  return <span className="initials" style={{ "--colour": silk(sum) } as CSSProperties} aria-hidden>{letters || <User size={18} />}</span>;
}

export function CopyText({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="copy">
      <input readOnly value={text} aria-label={label} onFocus={(e) => e.target.select()} />
      <Button onClick={async () => { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
        {copied ? <Check size={16} /> : <Copy size={16} />} {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  );
}

/** Calls `onChange` a moment after the typing stops. */
export function SearchBox({ label, onChange }: { label: string; onChange: (text: string) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <input type="search" className="search" aria-label={label} placeholder={label}
      onChange={(e) => { const text = e.target.value; clearTimeout(timer.current); timer.current = setTimeout(() => onChange(text), 300); }} />
  );
}

export function when(iso: string): string {
  const at = new Date(iso);
  const today = new Date().toDateString() === at.toDateString();
  return at.toLocaleString("en-IN", today ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/** "919800000001" as "+91 98000 00001". */
export function phoneText(phone: string | null): string {
  if (!phone) return "Number hidden by WhatsApp";
  return /^91\d{10}$/.test(phone) ? `+91 ${phone.slice(2, 7)} ${phone.slice(7)}` : `+${phone}`;
}
