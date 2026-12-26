import { useCallback, useState, type CSSProperties, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CircleAlert, Copy, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import type { BotFull, BotRow } from "../../../shared/api.ts";
import { BOX_NAMES } from "../../../shared/flow.ts";
import { api, ApiFailure } from "../api.ts";
import { BOX_INFO } from "../builder/boxInfo.ts";
import { silk, Swatch } from "../cloth.tsx";
import { useMay } from "../session.ts";
import { Button, Dialog, Empty, ErrorNote, Field, IconButton, Loading, messageOf, plural, SearchBox, Toggle, useLoad, when } from "../ui.tsx";

const STARTS_ON = { exact: "When a party taps or writes", contains: "When a message has the word", firstOfDay: "When a party writes for the first time that day" };

export function BotsPage() {
  const change = useMay()("bots", "change");
  const { data, error, reload } = useLoad(useCallback(() => api<BotRow[]>("GET", "/bots"), []));
  const [problem, setProblem] = useState<{ text: string; botId?: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [q, setQ] = useState("");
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
      <header className="page-head"><h1>Chatbots</h1>{change && <Button look="main" onClick={() => setAdding(true)}><Plus size={17} aria-hidden /> New chatbot</Button>}</header>
      {problem && <div className="note note-error" role="alert"><span>{problem.text}</span>{problem.botId && <Link to={`/bots/${problem.botId}`}>Open the bot</Link>}</div>}
      {error && <ErrorNote retry={reload}>{error}</ErrorNote>}
      {!data ? !error && <Loading /> : data.length === 0 ? (
        <Empty title="No bots yet"><p>A bot answers when a party taps a button or writes certain words.</p>{change && <Button look="main" onClick={() => setAdding(true)}>Make the first bot</Button>}</Empty>
      ) : (
        <>
          <SearchBox label="Search chatbots" onChange={setQ} />
          <div className="scroll">
            <table className="bots">
              <thead><tr>{change && <th>On</th>}<th>Chatbot</th><th className="wide-only">What it does</th><th className="wide-only">Changed</th><th><span className="sr">Actions</span></th></tr></thead>
              <tbody>{data.filter((b) => `${b.name} ${b.starts.flat().join(" ")}`.toLowerCase().includes(q.trim().toLowerCase())).map((b) => <BotLine key={b.id} bot={b} change={change} busy={busy === b.id} onRun={(action) => run(b, action)} onDelete={() => setRemoving(b)} />)}</tbody>
            </table>
          </div>
        </>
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

/** One bot, with a swatch woven from its lines as in a mill's sample book. */
function BotLine({ bot, change, busy, onRun, onDelete }: { bot: BotRow; change: boolean; busy: boolean; onRun: (action: () => Promise<unknown>) => void; onDelete: () => void }) {
  const go = useNavigate();
  const rows = bot.match === "firstOfDay" ? [] : bot.starts;
  return (
    <tr>
      {change && <td><Toggle on={bot.active} busy={busy} label={`${bot.name} is ${bot.active ? "on" : "off"}`} onChange={(active) => onRun(() => api("POST", `/bots/${bot.id}/active`, { active }))} /></td>}
      <td>
        <div className="bot-line">
          <Swatch colours={bot.match === "firstOfDay" ? [silk(0)] : rows.map((_, i) => silk(i))} />
          <div>
            <p><Link className="strong" to={`/bots/${bot.id}`}>{bot.name}</Link> {!change && <span className={`badge ${bot.active ? "badge-on" : ""}`}>{bot.active ? "On" : "Off"}</span>}</p>
            <p className="muted small">{STARTS_ON[bot.match]}{rows.length > 0 && ":"}</p>
            {rows.length > 0 && (
              <ul className="sample-words">
                {rows.slice(0, 5).map((words, i) => <li key={i} style={{ "--colour": silk(i) } as CSSProperties}><span className="dyed" />{words.join(", ") || <em>no words yet</em>}</li>)}
                {rows.length > 5 && <li>and {rows.length - 5} more</li>}
              </ul>
            )}
            {bot.errors > 0 && <p className="bad small"><CircleAlert size={15} aria-hidden /> {plural(bot.errors, "thing")} to fix before it can be on</p>}
          </div>
        </div>
      </td>
      <td className="wide-only"><ul className="sample-uses">{bot.uses.map((t) => { const Icon = BOX_INFO[t].icon; return <li key={t}><Icon size={15} aria-hidden />{BOX_NAMES[t]}</li>; })}</ul></td>
      <td className="nowrap wide-only">{when(bot.updatedAt)}</td>
      <td className="actions"><div className="row tight">
        <IconButton label={`Open ${bot.name}`} onClick={() => go(`/bots/${bot.id}`)}>{change ? <Pencil size={16} /> : <Eye size={17} />}</IconButton>
        {change && <><IconButton label={`Copy ${bot.name}`} disabled={busy} onClick={() => onRun(() => api("POST", `/bots/${bot.id}/copy`))}><Copy size={16} /></IconButton><IconButton label={`Delete ${bot.name}`} disabled={busy} onClick={onDelete}><Trash2 size={16} /></IconButton></>}
      </div></td>
    </tr>
  );
}

function NewBot({ onClose }: { onClose: () => void }) {
  const go = useNavigate();
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try {
      const bot = await api<BotFull>("POST", "/bots", Object.fromEntries(new FormData(e.currentTarget)));
      go(`/bots/${bot.id}`);
    } catch (err) { setError(messageOf(err)); }
  }
  return (
    <Dialog title="New bot" onClose={onClose}>
      <form onSubmit={submit}>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field label="Name" hint="Only your team sees it.">{(id) => <input id={id} name="name" required maxLength={100} data-focus />}</Field>
        <fieldset className="stack">
          <legend>Start with</legend>
          <label className="option"><input type="radio" name="start" value="empty" defaultChecked /><span><strong>An empty drawing</strong><br /><span className="muted">You add every box yourself</span></span></label>
          <label className="option"><input type="radio" name="start" value="complaints" /><span><strong>Complaint desk</strong><br /><span className="muted">Asks area, machine, problem and photo, gives a number and tells the team</span></span></label>
        </fieldset>
        <Button look="main" type="submit">Make bot</Button>
      </form>
    </Dialog>
  );
}
