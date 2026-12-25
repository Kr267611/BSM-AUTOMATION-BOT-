import { useCallback, useState } from "react";
import type { Settings, WebhookCall } from "../../../shared/api.ts";
import { api } from "../api.ts";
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
      <section>
        <h2>WhatsApp through Meta <State on={meta.missing.length === 0} /></h2>
        {meta.missing.length > 0 && <p>Add these to the server's settings, then restart it: {meta.missing.map((m, i) => <span key={m}>{i > 0 && ", "}<code>{m}</code></span>)}.</p>}
        <p>In the Meta app, open WhatsApp, then Configuration. Use this as the callback URL and subscribe to "messages":</p>
        <CopyText text={meta.webhookUrl} label="Meta callback URL" />
        {meta.verifyToken && <><p>Verify token:</p><CopyText text={meta.verifyToken} label="Meta verify token" /></>}
      </section>
      <section>
        <h2>Messages from com.bot <State on={!!combot.webhookUrl} /></h2>
        {combot.webhookUrl ? (
          <><p>In com.bot, open Channels, then Webhooks. Add this address and keep it private:</p><CopyText text={combot.webhookUrl} label="com.bot webhook address" /></>
        ) : <p>Set <code>COMBOT_WEBHOOK_SECRET</code> on the server to get an address for com.bot.</p>}
      </section>
      <section>
        <h2>Google Sheets <State on={!!google.email} /></h2>
        {google.email ? <><p>Share each sheet with this email as Editor:</p><CopyText text={google.email} label="Google email" /></> : <p>Set <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> on the server. Until then, rows wait here and nothing is lost.</p>}
        <p>{rows.waiting + rows.failed === 0 ? "No rows are waiting." : `${plural(rows.waiting, "row")} waiting${rows.failed ? `, ${rows.failed} given up` : ""}.`}</p>
        {rows.error && <div className="note note-error"><span>{rows.error}.</span><Button onClick={retry}>Try the rows again</Button></div>}
        {failed && <ErrorNote>{failed}</ErrorNote>}
      </section>
      <Calls />
    </div>
  );
}

const State = ({ on }: { on: boolean }) => <span className={`badge ${on ? "badge-on" : ""}`}>{on ? "Set up" : "Not set up"}</span>;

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
