import assert from "node:assert/strict";
import { test } from "node:test";
import type { Flow } from "../../shared/flow.ts";
import type { Out, Said } from "../src/engine/run.ts";
import { Alert, Bot, Contact, Message, Session, SheetRow, User } from "../src/models.ts";
import { findOrCreateContact, markDone } from "../src/services/contacts.ts";
import { endWaits, handleMessage, handleStatus, type Deps } from "../src/services/conversation.ts";
import type { IncomingMessage } from "../src/whatsapp/inbound.ts";
import { noSender, type Recipient } from "../src/whatsapp/sender.ts";
import { useDatabase } from "./db.ts";
import { box, flow, start } from "./helpers.ts";

useDatabase();

const PHONE = "919800000001";
let count = 0;
const incoming = (said: Said, extra: Partial<IncomingMessage> = {}): IncomingMessage =>
  ({ type: "message", id: `in-${++count}`, phone: PHONE, waUserId: "IN.a", name: "Ravi", at: new Date(), said, ...extra });
const text = (t: string, extra = {}) => incoming({ kind: "text", text: t }, extra);
const tap = (t: string, extra = {}) => incoming({ kind: "button", text: t, replyId: t }, extra);

function fakes(slow = 0) {
  const sent: { to: Recipient; out: Out }[] = [];
  const deps: Deps = {
    now: () => new Date(),
    sender: { ready: true, send: async (to, out) => { if (slow) await new Promise((r) => setTimeout(r, slow)); sent.push({ to, out: out as Out }); return { id: `out-${++count}` }; } },
  };
  return { deps, sent, texts: () => sent.map((s) => s.out.text) };
}
const live = (name: string, f: Flow, active = true) => Bot.create({ name, active, flow: f });

const taps = () => flow([start("Call owner", "Not interested"),
  box("m", "message", { text: "Owner's number is on its way, {{name}}" }),
  box("r", "sheet", { link: "x".repeat(30), tab: "Taps", columns: [{ id: "1", header: "Button", value: "{{message}}" }, { id: "2", header: "Phone", value: "{{phone}}" }] }),
  box("s", "save", { to: "contact", field: "engagement", value: "Stop" }),
  box("bye", "message", { text: "Okay, no more offers." })],
  "start/row:r1>m", "m>r", "start/row:r2>s", "s>bye");
const asking = (waitMinutes: number | null = null) => flow([start("complaint"),
  box("q", "question", { text: "Area?", options: [{ id: "a", label: "Office" }, { id: "b", label: "Plant" }], waitMinutes }),
  box("m", "message", { text: "Noted {{message}}" }), box("late", "message", { text: "Are you there?" })],
  "start/row:r1>q", "q/opt:a>m", "q/opt:b>m", "q/noInput>late");

test("a tap gets its reply, a message log and one waiting sheet row", async () => {
  await live("Taps", taps());
  const { deps, sent } = fakes();
  await handleMessage(tap("Call owner"), deps);
  assert.deepEqual(sent, [{ to: { phone: PHONE, waUserId: "IN.a" }, out: { text: "Owner's number is on its way, Ravi" } }]);
  const log = await Message.find().sort({ at: 1 });
  assert.deepEqual(log.map((m) => [m.direction, m.kind, m.text, m.status]), [["in", "button", "Call owner", "received"], ["out", "text", "Owner's number is on its way, Ravi", "sent"]]);
  const rows = await SheetRow.find();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0]!.cells.map((c) => [c.header, c.value]), [["Button", "Call owner"], ["Phone", PHONE]]);
});

test("a repeated delivery is answered once, also when both arrive together", async () => {
  await live("Taps", taps());
  const { deps, sent } = fakes(20);
  const message = tap("Call owner");
  await Promise.all([handleMessage(message, deps), handleMessage(message, deps)]);
  await handleMessage(message, deps);
  assert.equal(sent.length, 1);
  assert.equal(await Message.countDocuments({ direction: "in" }), 1);
});

test("two quick messages from one party are answered one after the other", async () => {
  await live("Complaint", asking());
  const { deps, texts } = fakes(20);
  await Promise.all([handleMessage(text("complaint"), deps), handleMessage(text("Plant"), deps)]);
  assert.deepEqual(texts(), ["Area?", "Noted Plant"]);
  assert.equal(await Session.countDocuments(), 0);
});

test("a party without a phone number is answered", async () => {
  await live("Taps", taps());
  const { deps, sent } = fakes();
  await handleMessage(tap("Call owner", { phone: null, waUserId: "IN.b" }), deps);
  await handleMessage(tap("Call owner", { phone: null, waUserId: "IN.c" }), deps);
  assert.deepEqual(sent.map((s) => s.to), [{ phone: null, waUserId: "IN.b" }, { phone: null, waUserId: "IN.c" }]);
});

test("one person is one contact, whether known by phone, by user ID or both", async () => {
  const a = await findOrCreateContact({ phone: PHONE, waUserId: null, name: "Ravi" });
  const b = await findOrCreateContact({ phone: PHONE, waUserId: "IN.a", name: "Other" });
  const c = await findOrCreateContact({ phone: null, waUserId: "IN.a", name: null });
  assert.equal(String(a._id), String(b._id));
  assert.equal(String(a._id), String(c._id));
  assert.equal(c.name, "Ravi");
  // First seen without a phone number, and separately under the phone number: the ID moves to the contact with the phone.
  await findOrCreateContact({ phone: null, waUserId: "IN.z", name: "Asha" });
  await findOrCreateContact({ phone: "919800000009", waUserId: null, name: "Asha" });
  const both = await findOrCreateContact({ phone: "919800000009", waUserId: "IN.z", name: "Asha" });
  assert.equal(both.waUserId, "IN.z");
  const together = await Promise.all([1, 2, 3].map(() => findOrCreateContact({ phone: "919800000010", waUserId: "IN.n", name: "New" })));
  assert.equal(new Set(together.map((t) => String(t._id))).size, 1);
});

test("a delivery older than 24 hours is logged, not answered", async () => {
  await live("Taps", taps());
  const { deps, sent } = fakes();
  await handleMessage(tap("Call owner", { at: new Date(Date.now() - 25 * 3600_000) }), deps);
  assert.equal(sent.length, 0);
  assert.equal(await Message.countDocuments({ direction: "in", handled: true }), 1);
});

test("STOP opts the party out, and so does a bot that sets Engagement to Stop", async () => {
  await live("Taps", taps());
  const { deps, texts } = fakes();
  await handleMessage(text("Stop."), deps);
  let c = await Contact.findOne({ phone: PHONE });
  assert.equal(c!.optedOut, true);
  assert.equal(c!.engagement, "Stop");
  assert.ok(c!.optedOutAt);

  await handleMessage(tap("Not interested", { phone: "919800000002", waUserId: "IN.2" }), deps);
  c = await Contact.findOne({ phone: "919800000002" });
  assert.deepEqual([c!.optedOut, c!.engagement], [true, "Stop"]);
  assert.deepEqual(texts(), ["Okay, no more offers."]);
});

test("a wrong engagement value from a bot is ignored, other fields are kept", async () => {
  await live("Save", flow([start("go"),
    box("a", "save", { to: "contact", field: "engagement", value: "{{message}}" }),
    box("b", "save", { to: "contact", field: "city", value: "Surat" }),
    box("c", "save", { to: "contact", field: "loom", value: "Rapier" }),
    box("m", "message", { text: "{{city}} {{loom}} {{engagement}}" })], "start/row:r1>a", "a>b", "b>c", "c>m"));
  const { deps, texts } = fakes();
  await handleMessage(text("go"), deps);
  const c = await Contact.findOne({ phone: PHONE });
  assert.deepEqual([c!.engagement, c!.city, c!.custom.get("loom")], [null, "Surat", "Rapier"]);
  assert.deepEqual(texts(), ["Surat Rapier "]);
});

test("in the middle of a question, another bot's button switches to that bot", async () => {
  await live("Complaint", asking());
  await live("Taps", taps());
  const { deps, texts } = fakes();
  await handleMessage(text("complaint"), deps);
  await handleMessage(tap("Call owner"), deps);
  assert.deepEqual(texts(), ["Area?", "Owner's number is on its way, Ravi"]);
  assert.equal(await Session.countDocuments(), 0);
});

test("a switched-off bot stays silent", async () => {
  await live("Taps", taps(), false);
  const { deps, sent } = fakes();
  await handleMessage(tap("Call owner"), deps);
  assert.equal(sent.length, 0);
});

test("no reply in time takes the question's line, once", async () => {
  await live("Complaint", asking(10));
  const { deps, texts } = fakes();
  await handleMessage(text("complaint"), deps);
  await endWaits(deps, new Date(Date.now() + 9 * 60_000));
  assert.deepEqual(texts(), ["Area?"]);
  const later = new Date(Date.now() + 11 * 60_000);
  await Promise.all([endWaits(deps, later), endWaits(deps, later)]);
  assert.deepEqual(texts(), ["Area?", "Are you there?"]);
  assert.equal(await Session.countDocuments(), 0);
});

test("a question without a waiting time ends quietly after 24 hours", async () => {
  await live("Complaint", asking());
  const { deps, texts } = fakes();
  await handleMessage(text("complaint"), deps);
  await endWaits(deps, new Date(Date.now() + 25 * 3600_000));
  assert.deepEqual(texts(), ["Area?"]);
  assert.equal(await Session.countDocuments(), 0);
});

test("after a hand-over only exact words get the bot, until it is marked done", async () => {
  const user = await User.create({ name: "Agent", email: "agent@example.com", role: "Sales", passwordHash: "x" });
  await live("Hand over", flow([start("Call agent"), box("a", "alert", { userIds: [String(user._id)], text: "{{name}} wants a call" }), box("h", "handover", { userId: String(user._id) })], "start/row:r1>a", "a>h"));
  await live("Greeting", flow([box("start", "start", { match: "contains", rows: [{ id: "a", words: ["hello"] }] }), box("m", "message", { text: "Welcome" })], "start/row:a>m"));
  await live("Taps", taps());
  const { deps, texts } = fakes();
  await handleMessage(tap("Call agent"), deps);
  const c = await Contact.findOne({ phone: PHONE });
  assert.equal(String(c!.assignedTo), String(user._id));
  assert.deepEqual((await Alert.find()).map((a) => a.text), ["Ravi wants a call"]);
  await handleMessage(text("hello there"), deps);
  assert.deepEqual(texts(), []);
  await handleMessage(tap("Call owner"), deps);
  assert.equal(texts().length, 1);
  await markDone(String(c!._id));
  await handleMessage(text("hello there"), deps);
  assert.equal(texts().at(-1), "Welcome");
});

test("an alert also goes out on WhatsApp when the team member's 24-hour window is open", async () => {
  const user = await User.create({ name: "Agent", email: "agent@example.com", role: "Sales", passwordHash: "x", phone: "919800000005" });
  await live("Alert", flow([start("help"), box("a", "alert", { userIds: [String(user._id)], text: "Help {{name}}" })], "start/row:r1>a"));
  const { deps, sent } = fakes();
  await handleMessage(text("help"), deps);
  assert.equal(sent.length, 0);
  await handleMessage(text("good morning", { phone: "919800000005", waUserId: "IN.5", name: "Agent" }), deps);
  await handleMessage(text("help"), deps);
  assert.deepEqual(sent.map((s) => [s.to.phone, s.out.text]), [["919800000005", "Help Ravi"]]);
  assert.equal(await Alert.countDocuments(), 2);
});

test("first message of the day follows the Indian day", async () => {
  await live("Morning", flow([box("start", "start", { match: "firstOfDay" }), box("m", "message", { text: "Good day" })], "start>m"));
  let now = new Date();
  const { deps, texts } = fakes();
  deps.now = () => now;
  const at = (iso: string) => { now = new Date(iso); return now; };
  await handleMessage(text("a", { at: at("2026-12-25T18:00:00Z") }), deps); // 11:30 pm in India
  await handleMessage(text("b", { at: at("2026-12-25T18:10:00Z") }), deps); // 11:40 pm
  assert.equal(texts().length, 1);
  await handleMessage(text("c", { at: at("2026-12-25T18:40:00Z") }), deps); // 12:10 am, a new day
  assert.equal(texts().length, 2);
});

test("without a WhatsApp connection the reply is kept as failed, with the reason", async () => {
  await live("Taps", taps());
  await handleMessage(tap("Call owner"), { now: () => new Date(), sender: noSender });
  const out = await Message.findOne({ direction: "out" });
  assert.equal(out!.status, "failed");
  assert.match(out!.error!, /not connected yet/);
  assert.equal(await SheetRow.countDocuments(), 1);
});

test("a late 'delivered' does not overwrite 'read'", async () => {
  await live("Taps", taps());
  const { deps } = fakes();
  await handleMessage(tap("Call owner"), deps);
  const out = await Message.findOne({ direction: "out" });
  const status = async (s: "read" | "delivered" | "failed", error: string | null = null) => {
    await handleStatus({ type: "status", id: out!.waMessageId!, status: s, error });
    return (await Message.findById(out!._id))!.status;
  };
  assert.equal(await status("delivered"), "delivered");
  assert.equal(await status("read"), "read");
  assert.equal(await status("delivered"), "read");
  await handleStatus({ type: "status", id: "unknown", status: "read", error: null });
});

test("an alert whose values are all empty still arrives, and the party gets one reply", async () => {
  const user = await User.create({ name: "Agent", email: "agent@example.com", role: "Sales", passwordHash: "x" });
  await live("Alert", flow([start("help"), box("m", "message", { text: "Noted" }), box("a", "alert", { userIds: [String(user._id)], text: "{{city}}" })], "start/row:r1>m", "m>a"));
  const { deps, texts } = fakes();
  await handleMessage(text("help"), deps);
  assert.deepEqual(texts(), ["Noted"]);
  assert.equal((await Alert.findOne())!.text, "(no text)");
});

test("an error after a reply does not make the bot repeat the reply", async (t) => {
  await live("Taps", taps());
  const { deps, texts } = fakes();
  const broken = t.mock.method(SheetRow, "create", () => Promise.reject(new Error("database is away")));
  const message = tap("Call owner");
  await assert.rejects(handleMessage(message, deps), /database is away/);
  broken.mock.restore();
  await handleMessage(message, deps);
  assert.equal(texts().length, 1);
});
