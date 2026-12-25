import { useCallback, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Copy, Plus, Trash2 } from "lucide-react";
import type { BotFull, BotRow } from "../../../shared/api.ts";
import { api, ApiFailure } from "../api.ts";
import { Button, Dialog, Empty, ErrorNote, Field, IconButton, Loading, messageOf, plural, Toggle, useLoad, when } from "../ui.tsx";

const STARTS_ON = { exact: "Exactly", contains: "Contains", firstOfDay: "First message of the day" };

export function BotsPage() {
  const { data, error, reload } = useLoad(useCallback(() => api<BotRow[]>("GET", "/bots"), []));
  const [problem, setProblem] = useState<{ text: string; botId?: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<BotRow | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  async function run(bot: BotRow, action: () => Promise<unknown>) {
    setBusy(bot.id);
    setProblem(null);
    try { await action(); } catch (e) {
      setProblem({ text: `${bot.name}: ${messageOf(e)}`, botId: e instanceof ApiFailure && e.problems.length ? bot.id : undefined });
    }
    await reload();
    setBusy(null);
  }

  return (
    <div className="page">
      <header className="page-head"><h1>Bots</h1><Button look="main" onClick={() => setAdding(true)}><Plus size={17} /> New bot</Button></header>
      {problem && <div className="note note-error" role="alert"><span>{problem.text}</span>{problem.botId && <Link to={`/bots/${problem.botId}`}>Open the bot</Link>}</div>}
      {error && <ErrorNote retry={reload}>{error}</ErrorNote>}
      {!data ? !error && <Loading /> : data.length === 0 ? (
        <Empty title="No bots yet"><p>A bot answers when a party taps a button or writes certain words.</p><Button look="main" onClick={() => setAdding(true)}>Make the first bot</Button></Empty>
      ) : (
        <div className="scroll">
          <table>
            <thead><tr><th>On</th><th>Name</th><th>Starts on</th><th>Changed</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {data.map((b) => (
                <tr key={b.id}>
                  <td><Toggle on={b.active} busy={busy === b.id} label={`${b.name} is ${b.active ? "on" : "off"}`} onChange={(active) => run(b, () => api("POST", `/bots/${b.id}/active`, { active }))} /></td>
                  <td><Link className="strong" to={`/bots/${b.id}`}>{b.name}</Link>{b.errors > 0 && <div className="bad small">{plural(b.errors, "thing")} to fix before it can be on</div>}</td>
                  <td>{STARTS_ON[b.match]}{b.match !== "firstOfDay" && <div className="tags">{b.starts.slice(0, 6).map((s) => <span key={s}>{s}</span>)}{b.starts.length > 6 && <span>+{b.starts.length - 6}</span>}</div>}</td>
                  <td className="nowrap">{when(b.updatedAt)}</td>
                  <td className="nowrap actions">
                    <IconButton label={`Copy ${b.name}`} disabled={busy === b.id} onClick={() => run(b, () => api("POST", `/bots/${b.id}/copy`))}><Copy size={17} /></IconButton>
                    <IconButton label={`Delete ${b.name}`} disabled={busy === b.id} onClick={() => setRemoving(b)}><Trash2 size={17} /></IconButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {adding && <NewBot onClose={() => setAdding(false)} />}
      {removing && (
        <Dialog title={`Delete "${removing.name}"?`} onClose={() => setRemoving(null)}>
          <p>{removing.active ? "This bot is on. Parties will stop getting its replies. " : ""}This cannot be undone.</p>
          <div className="row"><Button look="danger" onClick={() => { const b = removing; setRemoving(null); void run(b, () => api("DELETE", `/bots/${b.id}`)); }}>Delete bot</Button><Button onClick={() => setRemoving(null)}>Keep it</Button></div>
        </Dialog>
      )}
    </div>
  );
}

function NewBot({ onClose }: { onClose: () => void }) {
  const go = useNavigate();
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const bot = await api<BotFull>("POST", "/bots", { name: new FormData(e.currentTarget).get("name") });
      go(`/bots/${bot.id}`);
    } catch (err) { setError(messageOf(err)); }
  }
  return (
    <Dialog title="New bot" onClose={onClose}>
      <form onSubmit={submit}>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field label="Name" hint="Only your team sees it.">{(id) => <input id={id} name="name" required maxLength={100} autoFocus />}</Field>
        <Button look="main" type="submit">Make bot</Button>
      </form>
    </Dialog>
  );
}
