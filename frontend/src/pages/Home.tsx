import { useCallback, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Check, Plus, Upload } from "lucide-react";
import type { AlertRow, Home, Overview } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { silk } from "../cloth.tsx";
import { DayChart } from "../DayChart.tsx";
import { useMay } from "../session.ts";
import { Button, ErrorNote, Initials, Loading, PeriodChoice, plural, useLoad, useRepeat, when, type Period } from "../ui.tsx";

export function HomePage() {
  const { data, error, reload, setData } = useLoad(useCallback(() => api<Home>("GET", "/home"), []));
  useRepeat(reload, 30);

  async function seen(id: string) {
    setData((h) => h && { ...h, alerts: h.alerts.filter((a) => a.id !== id) });
    await api("POST", `/home/alerts/${id}/seen`).catch(() => reload());
  }

  if (error && !data) return <div className="page"><ErrorNote retry={reload}>{error}</ErrorNote></div>;
  if (!data) return <Loading />;
  const { today, taps, alerts, system, waiting, campaigns } = data;
  return (
    <div className="page home">
      <header className="page-head"><h1>Dashboard</h1><QuickLinks /></header>

      <ul className="numbers">
        <li><Link to="/chats"><span>Waiting for a person</span><strong className={waiting.chats ? "warn" : ""}>{waiting.chats}</strong></Link></li>
        {waiting.complaints !== null && <li><Link to="/complaints"><span>Complaints not closed</span><strong>{waiting.complaints}</strong></Link></li>}
        <li><div><span>Messages in today</span><strong>{today.received.toLocaleString("en-IN")}</strong></div></li>
        <li><div><span>Messages out today</span><strong>{today.sent.toLocaleString("en-IN")}</strong></div></li>
        <li><div><span>Not sent today</span><strong className={today.failed ? "bad" : ""}>{today.failed}</strong></div></li>
      </ul>

      {system && (
        <div className="stack">
          {system.liveBots === 0 && <div className="note"><span>No chatbot is on, so nobody gets an automatic reply.</span><Link to="/bots">Open chatbots</Link></div>}
          {!system.sendingReady && <div className="note"><span>WhatsApp sending is not connected yet. You can still build bots and try them on the test phone.</span><Link to="/connections">Connect the number</Link></div>}
          {system.broken.map((c, i) => <div key={i} className="note note-error"><span>The connection {c.name} does not work: {c.error.replace(/\.$/, "")}.</span><Link to="/connections">Fix this</Link></div>)}
          {system.silent && <div className="note"><span>Messages from parties do not come in, so no bot can answer. {system.silent}.</span><Link to="/connections">Open connections</Link></div>}
          {system.tokenEnds && <div className="note"><span>The WhatsApp access token ends on {when(system.tokenEnds)}. Nothing can be sent after that.</span><Link to="/connections">Enter a new one</Link></div>}
          {system.stuckRows > 0 && <div className="note note-error"><span>{plural(system.stuckRows, "row")} could not be written to Google Sheets: {system.stuckReason}.</span><Link to="/google">Fix this</Link></div>}
        </div>
      )}

      <div className="home-main">
        <section className="card">
          <h2>For you</h2>
          {alerts.length === 0 ? <p className="muted">Nothing is waiting for you. When a bot hands you a party, it shows up here.</p> : <Alerts list={alerts} onSeen={seen} />}
        </section>
        <OverviewPart />
      </div>
      <div className="home-main">
        {campaigns.length > 0 && (
          <section className="card">
            <h2>Campaigns being sent</h2>
            <ul className="bars">{campaigns.map((c) => <Bar key={c.id} name={<Link to={`/campaigns/${c.id}`}>{c.name}</Link>} value={`${c.done} of ${c.total}`} part={c.total ? c.done / c.total : 0} />)}</ul>
          </section>
        )}
        <Taps taps={taps} />
      </div>
    </div>
  );
}

function OverviewPart() {
  const [days, setDays] = useState<Period>("30");
  const { data, error, reload } = useLoad(useCallback(() => api<Overview>("GET", `/home/overview?days=${days}`), [days]));
  if (error) return <ErrorNote retry={reload}>{error}</ErrorNote>;
  if (!data || (!data.contacts && !data.campaigns)) return null;
  const { contacts, campaigns } = data;
  const added = contacts?.days.reduce((n, d) => n + d.count, 0) ?? 0;
  return (
    <section className="card">
      <header className="page-head"><h2>{contacts ? "Contacts overview" : "Campaigns overview"}</h2><PeriodChoice value={days} onChange={setDays} /></header>
      {contacts && <><p className="sum"><strong>{added.toLocaleString("en-IN")}</strong> <span className="muted">new {added === 1 ? "contact" : "contacts"}, {contacts.total.toLocaleString("en-IN")} in all</span></p><DayChart days={contacts.days} unit={["new contact", "new contacts"]} colour={silk(1)} /></>}
      {campaigns && <dl className="totals">{([["Campaigns", campaigns.count], ["Messages sent", campaigns.sent], ["Delivered", campaigns.delivered], ["Read", campaigns.read]] as const).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v.toLocaleString("en-IN")}</dd></div>)}</dl>}
    </section>
  );
}

function QuickLinks() {
  const may = useMay();
  return (
    <div className="row">
      {may("contacts", "change") && <Link className="btn" to="/contacts/import"><Upload size={17} aria-hidden /> Import contacts</Link>}
      {may("campaigns", "change") && <Link className="btn btn-main" to="/campaigns/new"><Plus size={17} aria-hidden /> New campaign</Link>}
    </div>
  );
}

function Bar({ name, value, part }: { name: ReactNode; value: string; part: number }) {
  return <li><span>{name}</span><span className="muted">{value}</span><i style={{ "--part": `${part * 100}%` } as CSSProperties} aria-hidden /></li>;
}

function Taps({ taps }: { taps: Home["taps"] }) {
  const most = Math.max(...taps.map((t) => t.count), 1);
  return (
    <section className="card">
      <h2>Buttons tapped in the last 7 days</h2>
      {taps.length === 0 ? <p className="muted">No taps yet. Once parties tap your buttons, they are counted here.</p>
        : <ul className="bars">{taps.map((t) => <Bar key={t.text} name={t.text} value={`${plural(t.count, "tap")}, ${t.people} ${t.people === 1 ? "person" : "people"}`} part={t.count / most} />)}</ul>}
    </section>
  );
}

function Alerts({ list, onSeen }: { list: AlertRow[]; onSeen: (id: string) => void }) {
  return (
    <ul className="alerts">
      {list.map((a) => (
        <li key={a.id}>
          <Initials name={a.contactName} />
          <div>
            <p className="alert-who">{a.contactId ? <Link className="strong" to={`/chats/${a.contactId}`}>{a.contactName}</Link> : <strong>{a.contactName}</strong>} <time dateTime={a.at}>{when(a.at)}</time></p>
            <p className="alert-text">{a.text}</p>
          </div>
          <Button onClick={() => onSeen(a.id)}><Check size={16} aria-hidden /> Done</Button>
        </li>
      ))}
    </ul>
  );
}
