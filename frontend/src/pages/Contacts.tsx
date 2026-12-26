import { useCallback, useState } from "react";
import { Link } from "react-router-dom";
import type { ContactPage, ContactRow } from "../../../shared/api.ts";
import { api } from "../api.ts";
import { canBuild, useMe } from "../session.ts";
import { Button, Dialog, Empty, ErrorNote, Initials, Loading, messageOf, phoneText, SearchBox, useLoad, when } from "../ui.tsx";

export function ContactsPage() {
  const me = useMe();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const { data, error, reload } = useLoad(useCallback(() => api<ContactPage>("GET", `/contacts?${new URLSearchParams({ q, page: String(page) })}`), [q, page]));
  const [allowing, setAllowing] = useState<ContactRow | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  async function allow(c: ContactRow) {
    setAllowing(null);
    try { await api("PATCH", `/contacts/${c.id}`, { optedOut: false }); setFailed(null); } catch (e) { setFailed(messageOf(e)); }
    await reload();
  }
  return (
    <div className="page">
      <header className="page-head"><h1>Contacts</h1><SearchBox label="Search name, number or city" onChange={(t) => { setQ(t); setPage(0); }} /></header>
      {(error || failed) && <ErrorNote retry={error ? reload : undefined}>{error ?? failed}</ErrorNote>}
      {!data ? !error && <Loading /> : data.items.length === 0 ? (
        <Empty title={q ? "No contact matches" : "No contacts yet"}>{!q && <p>Everyone who writes to the WhatsApp number is added here by itself.</p>}</Empty>
      ) : (
        <div className="scroll">
          <table>
            <thead><tr><th>Name</th><th>Number</th><th>City</th><th>Engagement</th><th>Marketing</th><th>Last message</th></tr></thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id}>
                  <td><span className="who"><Initials name={c.name} /><Link className="strong" to={`/chats/${c.id}`}>{c.name || "No name"}</Link></span></td>
                  <td className="nowrap">{phoneText(c.phone)}</td>
                  <td>{c.city}</td>
                  <td>{c.engagement && <span className={`badge badge-${c.engagement}`}>{c.engagement}</span>}</td>
                  <td>{c.optedOut ? <span className="row tight"><span className="bad">Never send</span>{canBuild(me) && <Button look="quiet" onClick={() => setAllowing(c)}>Allow</Button>}</span> : "Allowed"}</td>
                  <td className="nowrap">{c.lastMessageAt && when(c.lastMessageAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {data && (page > 0 || data.more) && <div className="row pad"><Button disabled={page === 0} onClick={() => setPage(page - 1)}>Back</Button><Button disabled={!data.more} onClick={() => setPage(page + 1)}>Next</Button></div>}
      {allowing && (
        <Dialog title="Allow marketing messages again?" onClose={() => setAllowing(null)}>
          <p>{allowing.name || phoneText(allowing.phone)} asked not to get offers. Allow them again only if this person has told you so.</p>
          <div className="row"><Button look="main" onClick={() => allow(allowing)}>Allow marketing</Button><Button onClick={() => setAllowing(null)}>Leave it off</Button></div>
        </Dialog>
      )}
    </div>
  );
}
