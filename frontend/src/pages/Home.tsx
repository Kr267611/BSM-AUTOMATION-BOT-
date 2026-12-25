import { useCallback, useEffect } from "react";
import { Link } from "react-router-dom";
import type { Home } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { Button, ErrorNote, Loading, plural, useLoad, when } from "../ui.tsx";

export function HomePage() {
  const { data, error, reload, setData } = useLoad(useCallback(() => api<Home>("GET", "/home"), []));
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) void reload(); }, 30_000); return () => clearInterval(t); }, [reload]);

  async function seen(id: string) {
    setData((h) => h && { ...h, alerts: h.alerts.filter((a) => a.id !== id) });
    await api("POST", `/home/alerts/${id}/seen`).catch(() => reload());
  }

  if (error && !data) return <div className="page"><ErrorNote retry={reload}>{error}</ErrorNote></div>;
  if (!data) return <Loading />;
  const { today, taps, alerts, system } = data;
  return (
    <div className="page">
      <h1>Home</h1>
      <p className="lead">
        Today: {plural(today.received, "message")} received, {plural(today.sent, "reply", "replies")} sent
        {today.failed > 0 && <>, <strong className="bad">{today.failed} failed</strong></>}.
      </p>

      {system && (
        <div className="stack">
          {system.liveBots === 0 && <div className="note"><span>No bot is on, so nobody gets an automatic reply.</span><Link to="/bots">Open bots</Link></div>}
          {!system.sendingReady && <div className="note"><span>WhatsApp sending is not connected yet. You can still build bots and try them on the test phone.</span><Link to="/settings">See connections</Link></div>}
          {system.stuckRows > 0 && <div className="note note-error"><span>{plural(system.stuckRows, "row")} could not be written to Google Sheets: {system.stuckReason}.</span><Link to="/settings">Fix this</Link></div>}
        </div>
      )}

      <section>
        <h2>For you</h2>
        {alerts.length === 0 ? <p className="muted">Nothing is waiting for you.</p> : (
          <ul className="alerts">
            {alerts.map((a) => (
              <li key={a.id}>
                <div>{a.contactId ? <Link to={`/chats/${a.contactId}`}>{a.contactName}</Link> : <strong>{a.contactName}</strong>} <time dateTime={a.at}>{when(a.at)}</time><p>{a.text}</p></div>
                <Button onClick={() => seen(a.id)}>Done</Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2>Button taps in the last 7 days</h2>
        {taps.length === 0 ? <p className="muted">No taps yet. They appear here as soon as a party taps a button.</p> : (
          <table className="narrow">
            <thead><tr><th>Button</th><th className="num">Taps</th><th className="num">People</th></tr></thead>
            <tbody>{taps.map((t) => <tr key={t.text}><td>{t.text}</td><td className="num">{t.count}</td><td className="num">{t.people}</td></tr>)}</tbody>
          </table>
        )}
      </section>
    </div>
  );
}
