import { useState, type FormEvent } from "react";
import type { Person } from "../../../shared/api.ts";
import { api } from "../api.ts";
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
      <form onSubmit={submit}>
        <div className="brand"><img src="/icon.svg" alt="" width={36} height={36} /><span>BSM Automation</span></div>
        <h1>Log in</h1>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field label="Email">{(id) => <input id={id} name="email" type="email" autoComplete="username" required autoFocus />}</Field>
        <Field label="Password">{(id) => <input id={id} name="password" type="password" autoComplete="current-password" required />}</Field>
        <Button look="main" type="submit" busy={busy}>Log in</Button>
        <p className="hint">No login yet, or forgot the password? Ask your Admin.</p>
      </form>
      <Threads />
    </div>
  );
}

/** The app's own picture: one message coming in, and a thread for each answer. */
function Threads() {
  const colours = ["--thread-1", "--thread-2", "--thread-3", "--thread-4", "--thread-5"];
  return (
    <svg className="threads" viewBox="0 0 600 800" preserveAspectRatio="xMidYMid slice" aria-hidden>
      {Array.from({ length: 25 }, (_, i) => {
        const y = 400 + (i - 12) * 34;
        return <path key={i} d={`M -20 400 C 240 400, 260 ${y}, 620 ${y}`} style={{ stroke: `var(${colours[i % 5]})` }} />;
      })}
    </svg>
  );
}
