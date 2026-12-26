import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, useParams } from "react-router-dom";
import { ArrowLeft, Check, CheckCheck, CircleAlert, MousePointerClick } from "lucide-react";
import type { Chat, ChatMessage, ContactPage } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { Button, Empty, ErrorNote, Initials, Loading, messageOf, phoneText, SearchBox, useLoad, when } from "../ui.tsx";

export function ChatsPage() {
  const { id } = useParams();
  const [q, setQ] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [page, setPage] = useState(0);
  const { data, error, reload } = useLoad(useCallback(
    () => api<ContactPage>("GET", `/chats?${new URLSearchParams({ q, page: String(page), ...(waiting ? { waiting: "1" } : {}) })}`), [q, waiting, page]));
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) void reload(); }, 10_000); return () => clearInterval(t); }, [reload]);

  return (
    <div className={`chats ${id ? "chats-open" : ""}`}>
      <div className="chat-list">
        <h1>Chats</h1>
        <SearchBox label="Search name or number" onChange={(t) => { setQ(t); setPage(0); }} />
        <div className="choice" role="group" aria-label="Which chats">
          {[false, true].map((w) => <button key={String(w)} type="button" aria-pressed={waiting === w} onClick={() => { setWaiting(w); setPage(0); }}>{w ? "Waiting for a person" : "All chats"}</button>)}
        </div>
        {error && <ErrorNote retry={reload}>{error}</ErrorNote>}
        {!data ? !error && <Loading /> : data.items.length === 0 ? <p className="muted pad">{q || waiting ? "No chat matches." : "No messages yet. A chat appears here when a party writes or taps a button."}</p> : (
          <ul>
            {data.items.map((c) => (
              <li key={c.id}>
                <NavLink to={`/chats/${c.id}`}>
                  <Initials name={c.name} />
                  <span className="chat-top"><strong>{c.name || phoneText(c.phone)}</strong>{c.lastMessageAt && <time dateTime={c.lastMessageAt}>{when(c.lastMessageAt)}</time>}</span>
                  <span className="chat-last">{c.lastMessage}</span>
                  {c.handedOver && <span className="badge">Waiting for a person</span>}
                </NavLink>
              </li>
            ))}
          </ul>
        )}
        {data && (page > 0 || data.more) && <div className="row pad"><Button disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</Button><Button disabled={!data.more} onClick={() => setPage(page + 1)}>Older</Button></div>}
      </div>
      {id ? <ChatView key={id} id={id} onChange={reload} /> : <div className="chat-view chat-none">{!!data?.items.length && <Empty title="Choose a chat to read it" />}</div>}
    </div>
  );
}

function ChatView({ id, onChange }: { id: string; onChange: () => void }) {
  const { data, error, reload } = useLoad(useCallback(() => api<Chat>("GET", `/chats/${id}`), [id]));
  const [failed, setFailed] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const newest = data?.messages.at(-1)?.id;
  useEffect(() => { const t = setInterval(() => { if (!document.hidden) void reload(); }, 5000); return () => clearInterval(t); }, [reload]);
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [newest]);

  if (error && !data) return <div className="chat-view"><ErrorNote retry={reload}>{error}</ErrorNote></div>;
  if (!data) return <div className="chat-view"><Loading /></div>;
  const { contact, messages } = data;

  async function done() {
    try { await api("POST", `/chats/${id}/done`); setFailed(null); } catch (e) { setFailed(messageOf(e)); }
    await reload();
    onChange();
  }
  return (
    <div className="chat-view">
      <header>
        <Link to="/chats" className="icon-btn back" aria-label="Back to all chats"><ArrowLeft size={18} /></Link>
        <Initials name={contact.name} />
        <div><h2>{contact.name || phoneText(contact.phone)}</h2><p className="muted">{[contact.name && phoneText(contact.phone), contact.city, contact.optedOut && "No marketing messages"].filter(Boolean).join(", ")}</p></div>
        {contact.handedOver && <Button onClick={done}>Mark as done</Button>}
      </header>
      {failed && <ErrorNote>{failed}</ErrorNote>}
      <div className="bubbles">{messages.map((m) => <Bubble key={m.id} m={m} />)}<div ref={end} /></div>
      <p className="chat-foot">{contact.handedOver ? "A person has this chat. Bots answer only exact words and buttons until it is marked as done." : "This page is for reading. Replying from here comes with Live Chat."}</p>
    </div>
  );
}

function Bubble({ m }: { m: ChatMessage }) {
  return (
    <div className={`bubble bubble-${m.direction}`}>
      {m.kind === "button" && <span className="tapped"><MousePointerClick size={14} aria-hidden /> Tapped</span>}
      <p>{m.text || <em>Photo, voice note or file</em>}</p>
      {m.options.length > 0 && <div className="tags">{m.options.map((o) => <span key={o}>{o}</span>)}</div>}
      <footer>
        <time dateTime={m.at}>{when(m.at)}</time>
        {m.direction === "out" && <Ticks status={m.status} />}
      </footer>
      {m.status === "failed" && <p className="bad small">Not sent: {m.error}</p>}
    </div>
  );
}

function Ticks({ status }: { status: string }) {
  if (status === "failed") return <CircleAlert size={15} className="bad" aria-label="Not sent" />;
  if (status === "sending") return <span>Sending</span>;
  if (status === "sent") return <Check size={15} aria-label="Sent" />;
  return <CheckCheck size={15} className={status === "read" ? "read" : ""} aria-label={status === "read" ? "Read" : "Delivered"} />;
}
