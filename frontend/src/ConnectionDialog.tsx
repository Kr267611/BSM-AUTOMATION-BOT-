import { useState, type FormEvent, type ReactNode } from "react";
import { FileSpreadsheet, Globe, MessageCircle, type LucideIcon } from "lucide-react";
import { CONNECTIONS, KEY_PLACES, ONE_ONLY, type ConnectionKind, type ConnectionRow, type KeyPlace } from "../../shared/connection.ts";
import { api, ApiFailure } from "./api.ts";
import { Button, Dialog, ErrorNote, Field, messageOf } from "./ui.tsx";

export const KIND_ICONS: Record<ConnectionKind, LucideIcon> = { whatsapp: MessageCircle, google: FileSpreadsheet, key: Globe };
const KINDS = Object.entries(CONNECTIONS) as [ConnectionKind, { name: string; about: string }][];

/** Adds an account or changes one. `taken`: kinds that are connected already. `onSaved` gets the connection's ID. */
export function ConnectionDialog({ connection, only, taken = [], onClose, onSaved }: { connection: ConnectionRow | null; only?: ConnectionKind; taken?: ConnectionKind[]; onClose: () => void; onSaved: (id: string) => unknown }) {
  const [kind, setKind] = useState<ConnectionKind | null>(connection?.kind ?? only ?? null);
  if (kind) return <Dialog key={kind} title={connection?.name ?? CONNECTIONS[kind].name} onClose={onClose}><ConnectionForm kind={kind} connection={connection} onSaved={onSaved} /></Dialog>;
  return (
    <Dialog title="Add connection" onClose={onClose}>
      <ul className="kinds">
        {KINDS.map(([k, { name, about }]) => {
          const Icon = KIND_ICONS[k];
          const has = ONE_ONLY.includes(k) && taken.includes(k);
          return <li key={k}><button type="button" disabled={has} onClick={() => setKind(k)}><span className="kind-icon"><Icon size={20} aria-hidden /></span><span><strong>{name}</strong><span className="muted">{has ? "Connected already. Edit it in the list." : about}</span></span></button></li>;
        })}
      </ul>
    </Dialog>
  );
}

function ConnectionForm({ kind, connection, onSaved }: { kind: ConnectionKind; connection: ConnectionRow | null; onSaved: (id: string) => unknown }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ text: string; tested: boolean } | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const anyway = (e.nativeEvent as SubmitEvent).submitter?.hasAttribute("data-anyway") ?? false;
    const { file, ...texts } = Object.fromEntries(new FormData(e.currentTarget));
    setBusy(true);
    try {
      const body = { kind, ...texts, ...(kind === "google" ? { json: await (file as File).text() } : {}), ...(kind === "key" ? { anyway } : {}) };
      await onSaved((await (connection ? api<{ id: string }>("PUT", `/connections/${connection.id}`, body) : api<{ id: string }>("POST", "/connections", body))).id);
    } catch (err) {
      setFailed({ text: messageOf(err), tested: err instanceof ApiFailure && err.status === 409 });
      setBusy(false);
    }
  }
  const Fields = FIELDS[kind];
  return (
    <form onSubmit={submit} autoComplete="off">
      <Field label="Name" hint="So that your team knows which account it is.">{(id) => <input id={id} name="name" defaultValue={connection?.name ?? (kind === "key" ? "" : CONNECTIONS[kind].name)} required maxLength={80} data-focus />}</Field>
      <Fields details={connection?.details ?? {}} saved={!!connection} />
      <p className="hint">Keys are locked away on the server. After saving, nobody can read them here, not even an Admin.</p>
      {failed && <ErrorNote>{failed.text}</ErrorNote>}
      <div className="row">
        <Button look="main" type="submit" busy={busy}>{busy ? "Testing" : "Test and save"}</Button>
        {kind === "key" && failed?.tested && <Button type="submit" busy={busy} data-anyway>Save anyway</Button>}
      </div>
    </form>
  );
}

type Part = { details: Record<string, string>; saved: boolean };

function Secret({ label, name, hint, saved, needed = true }: { label: string; name: string; hint?: ReactNode; saved: boolean; needed?: boolean }) {
  return <Field label={label} hint={hint}>{(id) => <input id={id} name={name} type="password" autoComplete="new-password" spellCheck={false} required={needed && !saved} placeholder={saved ? "Saved. Leave empty to keep it" : ""} />}</Field>;
}

const FIELDS: Record<ConnectionKind, (p: Part) => ReactNode> = {
  whatsapp: ({ details, saved }) => (
    <>
      <Field label="Phone number ID" hint="In the Meta app, open WhatsApp, then API Setup. It is not the phone number itself.">{(id) => <input id={id} name="phoneNumberId" inputMode="numeric" defaultValue={details.phoneNumberId} required />}</Field>
      <Field label="WhatsApp Business Account ID" hint="On the same page.">{(id) => <input id={id} name="businessId" inputMode="numeric" defaultValue={details.businessId} required />}</Field>
      <Secret label="Access token" name="token" saved={saved} hint="The one on that page stops after about a day. For daily use, make one for a system user in Meta's Business settings." />
      <Secret label="App secret" name="appSecret" saved={!!details.receives} needed={false} hint="In the Meta app, open App settings, then Basic. Without it, messages from parties cannot come in." />
    </>
  ),
  google: ({ saved }) => (
    <Field label="Key file" hint={saved ? "Choose a file only if the key has changed." : "The JSON file that Google Cloud gives you for a service account. Sheets are then shared with the email in it."}>{(id) => <input id={id} name="file" type="file" accept="application/json,.json" required={!saved} />}</Field>
  ),
  key: KeyFields,
};

const FIELD_NAMES: Partial<Record<KeyPlace, { label: string; placeholder: string }>> = {
  header: { label: "Name of the header", placeholder: "X-Api-Key" }, basic: { label: "User name", placeholder: "" }, query: { label: "Name in the address", placeholder: "key" },
};

function KeyFields({ details, saved }: Part) {
  const [place, setPlace] = useState((details.place ?? "bearer") as KeyPlace);
  const named = FIELD_NAMES[place];
  return (
    <>
      <Field label="Address of the program" hint="The key goes to this site and nowhere else.">{(id) => <input id={id} name="site" type="url" defaultValue={details.site} placeholder="https://api.example.com" required />}</Field>
      <Field label="How it takes the key" hint="The program's guide says it, often under Authentication.">
        {(id) => <select id={id} name="place" value={place} onChange={(e) => setPlace(e.target.value as KeyPlace)}>{Object.entries(KEY_PLACES).map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select>}
      </Field>
      {named ? <Field label={named.label}>{(id) => <input id={id} key={place} name="field" defaultValue={details.place === place ? details.field : ""} placeholder={named.placeholder} required />}</Field> : <input type="hidden" name="field" value="" />}
      <Secret label={place === "basic" ? "Password" : "Key"} name="key" saved={saved} hint={saved ? "If you change the site, enter it again." : undefined} />
      <Field label="Address to test with" hint="May stay empty. One that only reads something, such as https://api.example.com/me">{(id) => <input id={id} name="testUrl" type="url" defaultValue={details.testUrl} />}</Field>
    </>
  );
}
