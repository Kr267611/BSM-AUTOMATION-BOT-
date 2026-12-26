import { useState, type FormEvent } from "react";
import type { Person } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { silk, Stripes } from "../cloth.tsx";
import { Button, ErrorNote, Field, messageOf } from "../ui.tsx";

export function LoginPage({ onLogin }: { onLogin: (me: Person) => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    try {
      onLogin(await api<Person>("POST", "/login", { email: form.get("email"), password: form.get("password") }));
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }
  return (
    <div className="login">
      <div className="cloth login-cloth" aria-hidden><Stripes parts={SAREE} /></div>
      <form onSubmit={submit}>
        <div className="brand"><img src="/icon.svg" alt="" width={40} height={40} /><span>BSM Automation</span></div>
        <h1>Log in</h1>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field label="Email">{(id) => <input id={id} name="email" type="email" autoComplete="username" required autoFocus />}</Field>
        <Field label="Password">{(id) => <input id={id} name="password" type="password" autoComplete="current-password" required />}</Field>
        <Button look="main" type="submit" busy={busy}>Log in</Button>
        <p className="hint">No login yet, or forgot the password? Ask your Admin.</p>
      </form>
    </div>
  );
}

/** Border, body and border of one cloth: thread number and width. */
const SAREE = ([[2, 5], [0, 1], [2, 1], [0, 0.4], [1, 11], [0, 0.4], [1, 1.2], [3, 2.4], [1, 1.2], [0, 0.4], [1, 4], [4, 1.4], [0, 2.2], [4, 1.4], [2, 1], [0, 0.4], [2, 7]] as const)
  .map(([thread, width]) => ({ colour: silk(thread), width }));
