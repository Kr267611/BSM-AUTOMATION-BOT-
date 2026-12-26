import { useCallback, useState, type FormEvent, type ReactNode } from "react";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { HOOK_EVENTS, type Hook, type HookEvent, type Settings, type WebhookCall } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { silk } from "../cloth.tsx";
import { useMay } from "../session.ts";
import { Button, Confirm, CopyText, Dialog, ErrorNote, Field, IconButton, Loading, phoneText, plural, useAction, useLoad, when } from "../ui.tsx";

const CALL_STATUS: Record<WebhookCall["status"], string> = { new: "Waiting", done: "Done", notUnderstood: "Not understood", failed: "Failed" };

export function SettingsPage() {
  const { data, error, reload } = useLoad(useCallback(() => api<Settings>("GET", "/settings"), []));
  const change = useMay()("connections", "change");
  const { error: failed, run } = useAction();
  if (error && !data) return <div className="page"><ErrorNote retry={reload}>{error}</ErrorNote></div>;
  if (!data) return <Loading />;
  const { meta, combot, google, rows } = data;

  const retry = () => run(() => api("POST", "/settings/sheets/retry")).then(() => setTimeout(reload, 4000));
  return (
    <div className="page">
      <h1>Connections</h1>
      <Service name="WhatsApp through Meta" about="Receives what parties write and sends the bots' replies." on={meta.missing.length === 0} colour={silk(1)}>
        {meta.numberError && <ErrorNote retry={reload}>WhatsApp said: {meta.numberError}</ErrorNote>}
        {meta.number && (
          <dl className="facts">
            {([["Number", phoneText(meta.number.phone.replace(/\D/g, ""))], ["Name", meta.number.name], ["Quality", QUALITY[meta.number.quality] ?? meta.number.quality], ["State", STATE[meta.number.status] ?? meta.number.status], ["Parties we may write to first in a day", LIMIT[meta.number.limit ?? ""] ?? meta.number.limit]] as const)
              .filter(([, v]) => v).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
          </dl>
        )}
        <ol className="steps">
          {meta.missing.length > 0 && <li>Add these to the server's settings, then restart it: {meta.missing.map((m, i) => <span key={m}>{i > 0 && ", "}<code>{m}</code></span>)}.</li>}
          <li>In the Meta app, open WhatsApp, then Configuration. Use this as the callback URL:<CopyText text={meta.webhookUrl} label="Meta callback URL" /></li>
          {meta.verifyToken && <li>Use this as the verify token:<CopyText text={meta.verifyToken} label="Meta verify token" /></li>}
          <li>Subscribe to "messages".</li>
        </ol>
      </Service>
      <Service name="Messages from com.bot" about="Passes on what reaches the number while com.bot still runs it." on={!!combot.webhookUrl} colour={silk(3)}>
        {combot.webhookUrl ? (
          <><p>In com.bot, open Channels, then Webhooks. Add this address and keep it private:</p><CopyText text={combot.webhookUrl} label="com.bot webhook address" /></>
        ) : <p>Set <code>COMBOT_WEBHOOK_SECRET</code> on the server to get an address for com.bot.</p>}
      </Service>
      <Service name="Google Sheets" about="Bots add rows to your sheets." on={!!google.email} colour={silk(4)}>
        {google.email ? <><p>Share each sheet with this email as Editor:</p><CopyText text={google.email} label="Google email" /></> : <p>Set <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> on the server. Until then, rows wait here and nothing is lost.</p>}
        <p className="muted">{rows.waiting + rows.failed === 0 ? "No rows are waiting." : `${plural(rows.waiting, "row")} waiting${rows.failed ? `, ${rows.failed} given up` : ""}.`}</p>
        {rows.error && <div className="note note-error"><span>{rows.error}.</span>{change && <Button onClick={retry}>Try the rows again</Button>}</div>}
        {failed && <ErrorNote>{failed}</ErrorNote>}
      </Service>
      {change && <Hooks />}
      <Calls />
    </div>
  );
}

/** Meta's words for the number, as people say them. */
const QUALITY: Record<string, string> = { GREEN: "Good", YELLOW: "Falling: some parties block or report the messages", RED: "Bad: Meta may soon limit the number", UNKNOWN: "Not rated yet" };
const STATE: Record<string, string> = { CONNECTED: "Connected", PENDING: "Not finished at Meta", OFFLINE: "Not connected", FLAGGED: "Flagged by Meta", RESTRICTED: "Restricted by Meta", BANNED: "Banned by Meta", DISCONNECTED: "Not connected" };
const LIMIT: Record<string, string> = { "1K": "1,000", "2K": "2,000", "10K": "10,000", "100K": "1,00,000", UNLIMITED: "No limit" };

/** Other programs that want to know when something happens here. */
function Hooks() {
  const { data, error, reload } = useLoad(useCallback(() => api<Hook[]>("GET", "/settings/hooks"), []));
  const { error: failed, run } = useAction();
  const [editing, setEditing] = useState<Hook | "new" | null>(null);
  const [removing, setRemoving] = useState<Hook | null>(null);
  return (
    <Service name="Your other programs" about="Tells an address of your own at once when something happens here." on={!!data?.some((h) => h.active)} colour={silk(0)}>
      {(error || failed) && <ErrorNote>{error ?? failed}</ErrorNote>}
      <ul className="hooks">
        {data?.map((h) => (
          <li key={h.id}>
            <div><p><strong>{h.name}</strong> {!h.active && <span className="badge">Off</span>}</p><p className="muted small wrap">{h.url}</p><p className="small">{h.events.map((e) => HOOK_EVENTS[e]).join(", ")}</p>
              {h.lastError && <p className="bad small">Last call failed: {h.lastError}{h.waiting > 0 && `. ${plural(h.waiting, "call")} will be tried again`}</p>}</div>
            <IconButton label={`Edit ${h.name}`} onClick={() => setEditing(h)}><Pencil size={16} /></IconButton><IconButton label={`Disconnect ${h.name}`} onClick={() => setRemoving(h)}><Trash2 size={16} /></IconButton>
          </li>
        ))}
      </ul>
      <Button onClick={() => setEditing("new")}><Plus size={16} aria-hidden /> Connect a program</Button>
      {editing && <HookDialog hook={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void reload(); }} />}
      {removing && <Confirm title={`Disconnect "${removing.name}"?`} action="Disconnect" keep="Keep it" danger onClose={() => setRemoving(null)} onYes={() => void run(async () => { await api("DELETE", `/settings/hooks/${removing.id}`); await reload(); })}>It is told nothing from now on.</Confirm>}
    </Service>
  );
}

function HookDialog({ hook, onClose, onSaved }: { hook: Hook | null; onClose: () => void; onSaved: () => void }) {
  const { error, busy, run } = useAction();
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const body = { name: form.get("name"), url: form.get("url"), events: form.getAll("events"), active: !hook || form.get("active") === "on" };
    void run(async () => { await (hook ? api("PUT", `/settings/hooks/${hook.id}`, body) : api("POST", "/settings/hooks", body)); onSaved(); });
  }
  return (
    <Dialog title={hook ? hook.name : "Connect a program"} onClose={onClose}>
      <form onSubmit={submit}>
        {error && <ErrorNote>{error}</ErrorNote>}
        <Field label="Name">{(id) => <input id={id} name="name" defaultValue={hook?.name} required maxLength={80} data-focus />}</Field>
        <Field label="Address" hint="It must start with https:// and take a POST with JSON.">{(id) => <input id={id} name="url" type="url" defaultValue={hook?.url} required />}</Field>
        <fieldset><legend>Tell it about</legend>{(Object.entries(HOOK_EVENTS) as [HookEvent, string][]).map(([event, name]) => <label key={event} className="check"><input type="checkbox" name="events" value={event} defaultChecked={hook?.events.includes(event)} /> {name}</label>)}</fieldset>
        {hook && <><label className="check"><input type="checkbox" name="active" defaultChecked={hook.active} /> On</label><Field label="Secret key" hint="Each call is signed with it, in the heading X-Signature-256, so that the program can check the call is ours.">{() => <CopyText text={hook.secret} label="Secret key" />}</Field></>}
        <Button look="main" type="submit" busy={busy}>{hook ? "Save changes" : "Connect"}</Button>
      </form>
    </Dialog>
  );
}

/** The thread runs through once the service is set up, and is cut until then. */
function Service({ name, about, on, colour, children }: { name: string; about: string; on: boolean; colour: string; children: ReactNode }) {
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

function Calls() {
  const { data, error, reload } = useLoad(useCallback(() => api<WebhookCall[]>("GET", "/settings/webhooks"), []));
  return (
    <section>
      <header className="page-head"><h2>Latest calls from WhatsApp</h2><Button onClick={reload}>Refresh</Button></header>
      {error && <ErrorNote>{error}</ErrorNote>}
      {data?.length === 0 && <p className="muted">Nothing has come in yet.</p>}
      {data && data.length > 0 && (
        <ul className="calls">
          {data.map((c) => (
            <li key={c.id}>
              <details>
                <summary><time dateTime={c.at}>{when(c.at)}</time> {c.source === "meta" ? "Meta" : "com.bot"} <span className={c.status === "failed" || c.status === "notUnderstood" ? "bad" : "muted"}>{CALL_STATUS[c.status]}</span></summary>
                {c.error && <p className="bad">{c.error}</p>}
                <pre>{JSON.stringify(c.raw, null, 2)}</pre>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
