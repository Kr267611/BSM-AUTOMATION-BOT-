import { useCallback, useState, type ReactNode } from "react";
import type { Settings, WebhookCall } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { silk } from "../cloth.tsx";
import { Button, CopyText, ErrorNote, Loading, messageOf, plural, useLoad, when } from "../ui.tsx";

const CALL_STATUS: Record<WebhookCall["status"], string> = { new: "Waiting", done: "Done", notUnderstood: "Not understood", failed: "Failed" };

export function SettingsPage() {
  const { data, error, reload } = useLoad(useCallback(() => api<Settings>("GET", "/settings"), []));
  const [failed, setFailed] = useState<string | null>(null);
  if (error && !data) return <div className="page"><ErrorNote retry={reload}>{error}</ErrorNote></div>;
  if (!data) return <Loading />;
  const { meta, combot, google, rows } = data;

  async function retry() {
    try { await api("POST", "/settings/sheets/retry"); setFailed(null); } catch (e) { setFailed(messageOf(e)); }
    setTimeout(reload, 4000);
  }
  return (
    <div className="page">
      <h1>Connections</h1>
      <Service name="WhatsApp through Meta" about="Receives what parties write and sends the bots' replies." on={meta.missing.length === 0} colour={silk(1)}>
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
        {rows.error && <div className="note note-error"><span>{rows.error}.</span><Button onClick={retry}>Try the rows again</Button></div>}
        {failed && <ErrorNote>{failed}</ErrorNote>}
      </Service>
      <Calls />
    </div>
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
