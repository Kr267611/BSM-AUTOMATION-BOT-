/** The marketing series: parties and messages from a file, who gets what, and what comes back. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { Chat, ImportResult } from "../../shared/api.ts";
import { readMarketing, type MarketingHome, type MarketingParties, type MessagesAdded } from "../../shared/marketing.ts";
import { Bot, Connection, Contact, Message, Series, Template, WebhookLog, Workflow } from "../src/models.ts";
import { runMarketing } from "../src/services/marketing.ts";
import { processCall } from "../src/services/webhooks.ts";
import { MetaError } from "../src/whatsapp/graph.ts";
import { useApp } from "./app.ts";
import { box, flow, start } from "./helpers.ts";

const app = useApp();
const { api, login, world, deps } = app;
const usual = { ...deps };
const DAY = 24 * 3600_000;
/** A Tuesday, 11:30 in India. */
const TUESDAY = new Date("2027-01-05T06:00:00Z");
let cookie = "", clock = TUESDAY;
const at = (ms: number) => { clock = new Date(TUESDAY.getTime() + ms); };
beforeEach(async () => {
  Object.assign(deps, usual, { now: () => clock });
  at(-DAY);
  ({ cookie } = await login("Admin"));
});

const PARTIES = [
  ["Party name", "Mobile", "Greeting name", "WhatsApp permission", "Customer group", "Status"],
  ["Asha Textiles", "98000 00001", "Ashaben", "Yes", "A", ""], ["Bharat Prints", "9800000002", "", "yes", "B", ""], ["Chand Fabrics", "9800000003", "Chandbhai", "Yes", "", ""],
  ["Deep Silks", "9800000004", "", "No", "A", ""], ["Ekta Sarees", "9800000005", "", "", "A", ""],
];
const MESSAGES = [
  ["No", "Message", "Buttons", "Group A: big parties of before", "Group B", "No group", "Name at WhatsApp", "Parties per day"],
  ["1", "Dear {{1}}, we miss you.", "Yes, call me\nNot interested", "1", "2", "1", "week_1", "10"],
  ["2", "Dear {{1}}, new prints are here.", "", "2", "1", "2", "week_2", ""],
];
async function call<T>(method: string, path: string, body?: unknown, as = cookie): Promise<T> {
  const res = await api(as, method, `/api/marketing${path}`, body);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body as T;
}
const home = () => call<MarketingHome>("GET", "");
const parties = (more = "") => call<MarketingParties>("GET", `/parties?view=all&group=&q=${more}`);
async function addFile(sheets = [PARTIES, MESSAGES]) {
  const { parties: rows, ...messages } = readMarketing(sheets);
  const made = messages.messages.length ? await call<MessagesAdded>("POST", "/import/messages", messages) : null;
  return { made, result: rows.length ? await call<ImportResult>("POST", "/import/parties", { rows }) : null };
}
const approve = () => Template.updateMany({}, { status: "Approved", metaId: "t" });
async function ready() { await addFile(); await approve(); }
const party = (n: number) => Contact.findOne({ phone: `91980000000${n}` }).lean();
const sentTo = () => world.sent.map((s) => { const c = s.content as { template: { name: string; components: { parameters: { text: string }[] }[] } }; return `${s.to.phone!.at(-1)} ${c.template.name} ${c.template.components[0]?.parameters[0]?.text}`; });
/** A call from Meta. */
const meta = async (value: object) => processCall(String((await WebhookLog.create({ source: "meta", raw: { entry: [{ changes: [{ value }] }] } }))._id), deps);
const writes = (n: number, body: string) => meta({ contacts: [], messages: [{ from: `91980000000${n}`, id: `w${Math.random()}`, timestamp: String(Math.floor(clock.getTime() / 1000)), type: "text", text: { body } }] });
const status = (id: string, s: string, code?: number) => meta({ statuses: [{ id, status: s, timestamp: String(Math.floor(clock.getTime() / 1000)), recipient_id: "919800000001", ...(code ? { errors: [{ code, title: "Message undeliverable" }] } : {}) }] });

test("a file brings parties and messages, and can be added again", async () => {
  const { made, result } = await addFile();
  assert.deepEqual(made, { added: 2, updated: 0, kept: 0 });
  assert.deepEqual([result!.added, result!.skipped], [5, []]);
  const h = await home();
  assert.deepEqual([h.counts.all, h.counts.allowed, h.perDay, h.days, h.at, h.active], [5, 3, 10, [2, 4], "11:30", false]);
  assert.deepEqual([h.groups.A.about, h.groups.A.parties, h.groups.none.parties, h.groups.C.order.length], ["big parties of before", 3, 1, 0]);
  const names = (g: "A" | "B") => h.groups[g].order.map((id) => h.messages.find((m) => m.id === id)!.name);
  assert.deepEqual([names("A"), names("B")], [["week_1", "week_2"], ["week_2", "week_1"]]);
  assert.deepEqual([h.messages[0]!.status, h.messages[0]!.content.buttons.map((b) => b.text), h.messages[0]!.content.footer], ["Draft", ["Yes, call me", "Not interested"], "Reply STOP for no more messages."]);

  await Contact.updateOne({ phone: "919800000001" }, { $set: { "marketing.sent": 1, optedOut: true, engagement: "Stop" } });
  const again = await addFile([[PARTIES[0]!, ["", "9800000001", "", "", "C", "Warm"], ["No number", "", "", "", "", ""], ["Again", "9800000001", "", "", "", ""]], MESSAGES]);
  assert.deepEqual([again.made, again.result!.updated, again.result!.skipped.length], [{ added: 0, updated: 0, kept: 2 }, 1, 2]);
  const p = (await party(1))!;
  assert.deepEqual([p.name, p.marketing!.greeting, p.marketing!.ok, p.marketing!.group, p.marketing!.sent, p.engagement], ["Asha Textiles", "Ashaben", true, "C", 1, "Stop"]);
});

test("a draft becomes what the file says, and a message that Meta has stays as it is", async () => {
  await addFile();
  const [one, two] = await Template.find().sort({ name: 1 });
  one!.set({ content: { ...one!.content, header: { ...one!.content.header, kind: "video" }, body: "Dear {{1}}, watch this." } });
  one!.markModified("content");
  await one!.save();
  await Template.updateOne({ _id: two!._id }, { $set: { "content.body": "Dear {{1}}, as Meta has it.", status: "Pending", metaId: "t2" } });
  assert.deepEqual((await addFile()).made, { added: 0, updated: 1, kept: 1 });
  const h = await home();
  assert.deepEqual(h.messages.map((m) => [m.status, m.content.header.kind, m.content.body]), [["Draft", "none", "Dear {{1}}, we miss you."], ["Pending", "none", "Dear {{1}}, as Meta has it."]]);
  assert.deepEqual(h.groups.A.order, [String(one!._id), String(two!._id)]);
  assert.deepEqual(await call("POST", "/submit"), { submitted: 1, problems: [] });
});

test("a message with room for a picture, but without one, goes to Meta as text only", async () => {
  await addFile();
  await Template.updateOne({ name: "week_1" }, { $set: { "content.header.kind": "video" } });
  assert.deepEqual(await call("POST", "/submit"), { submitted: 2, problems: [] });
  assert.deepEqual((await home()).messages.map((m) => [m.status, m.content.header.kind]), [["Pending", "none"], ["Pending", "none"]]);
});

test("a file without parties or messages, or with a message that cannot work, is refused", async () => {
  assert.throws(() => readMarketing([[["Colour"], ["Red"]]]), /neither parties nor messages/);
  const bad = readMarketing([[["Message", "Name at WhatsApp"], ["Dear {{1}} of {{2}}, hello.", "two"]]]);
  const { status: code, body } = await api(cookie, "POST", "/api/marketing/import/messages", { messages: bad.messages, about: {}, perDay: null });
  assert.deepEqual([code, /more than one blank/.test(body.error), await Template.countDocuments()], [422, true, 0]);
});

test("it goes on only when everything is ready", async () => {
  const on = () => api(cookie, "POST", "/api/marketing/active", { active: true });
  assert.match((await on()).body.error, /No party has permission.*no messages/);
  await addFile();
  const no = await on();
  assert.deepEqual([no.status, /2 messages have not gone to Meta yet/.test(no.body.error)], [409, true]);
  assert.deepEqual(await call("POST", "/submit"), { submitted: 2, problems: [] });
  assert.match((await on()).body.error, /still checking 2 messages/);
  await approve();
  deps.sender = { ...usual.sender, ready: false };
  assert.match((await on()).body.error, /not connected/);
  deps.sender = usual.sender;
  const [first] = await Template.find();
  const other = await Workflow.create({ name: "Old series", active: true, on: "time", key: "k", flow: flow([box("t", "trigger"), box("m", "template", { templateId: String(first!._id) })], "t>m") });
  assert.match((await on()).body.error, /"Old series" sends the same messages/);
  await other.deleteOne();
  const h = (await on()).body as MarketingHome;
  assert.deepEqual([h.active, h.nextAt, h.todo, h.due], [true, TUESDAY.toISOString(), [], 3]);
  assert.equal((await api(cookie, "DELETE", `/api/templates/${first!._id}`)).status, 409);
});

test("when Meta refuses the connection, the page says why and nothing can be sent", async () => {
  const saved = await Connection.create({ kind: "whatsapp", name: "WhatsApp", details: {}, locked: "x", state: "failed", error: "API access blocked." });
  const home = async () => (await api(cookie, "GET", "/api/marketing")).body as MarketingHome;
  const now = await home();
  assert.equal(now.whatsapp.broken, "API access blocked.");
  assert.match(now.todo[0]!, /^WhatsApp does not work at the moment/);
  assert.equal((await api(cookie, "POST", "/api/marketing/send")).status, 409);
  await saved.set({ state: "working", error: null }).save();
  assert.equal((await home()).whatsapp.broken, null);
  assert.doesNotMatch((await home()).todo.join(" "), /does not work/);
});

test("on its day each allowed party gets the next message of its group, once a week", async () => {
  await ready();
  await call("POST", "/active", { active: true });
  await runMarketing(deps);
  assert.equal(world.sent.length, 0);
  at(5000);
  await runMarketing(deps);
  await runMarketing(deps);
  assert.deepEqual(sentTo().sort(), ["1 week_1 Ashaben", "2 week_2 Sir/Madam", "3 week_1 Chandbhai"]);
  let h = await home();
  assert.deepEqual([h.running, h.last!.sent, h.last!.failed, h.counts.reached, h.sent.sent, h.due], [null, 3, 0, 3, 3, 0]);
  assert.equal(h.nextAt, new Date(TUESDAY.getTime() + 2 * DAY).toISOString());

  at(2 * DAY + 5000); // Thursday: too early for the next one
  await runMarketing(deps);
  assert.equal(world.sent.length, 3);
  at(7 * DAY + 5000);
  await runMarketing(deps);
  assert.deepEqual(sentTo().slice(3).sort(), ["1 week_2 Ashaben", "2 week_1 Sir/Madam", "3 week_2 Chandbhai"]);
  at(14 * DAY + 5000);
  await runMarketing(deps);
  assert.equal(world.sent.length, 6, "the series is over");
  const chat = (await api(cookie, "GET", `/api/chats/${(await party(1))!._id}`)).body as Chat;
  assert.deepEqual(chat.messages.map((m) => m.by), ["Marketing", "Marketing"]);
  h = await home();
  assert.deepEqual(h.messages.map((m) => m.parties), [3, 3]);
});

test("the number for a day holds, and whose series is running comes first", async () => {
  await ready();
  await call("PUT", "/times", { days: [2], at: "11:30", perDay: 2 });
  await Contact.updateOne({ phone: "919800000003" }, { $set: { "marketing.sent": 1, "marketing.got": [(await Template.findOne({ name: "week_1" }))!._id], "marketing.lastAt": new Date(TUESDAY.getTime() - 7 * DAY) } });
  await call("POST", "/active", { active: true });
  at(1000);
  await runMarketing(deps);
  assert.deepEqual(sentTo(), ["3 week_2 Chandbhai", "1 week_1 Ashaben"]);
});

test("an answer makes the party Hot and pauses the series, Warm lets it go on, and STOP ends it", async () => {
  await ready();
  await call("POST", "/send");
  await runMarketing(deps);
  assert.equal(world.sent.length, 3);
  await writes(1, "Send me the new prints");
  await writes(2, "STOP");
  await writes(5, "Hello"); // got nothing, so this is no answer
  assert.deepEqual([(await party(1))!.engagement, (await party(2))!.engagement, (await party(5))!.engagement], ["Hot", "Stop", null]);
  const answered = await call<MarketingParties>("GET", "/parties?view=answered&group=&q=");
  assert.deepEqual(answered.items.map((p) => p.answer).sort(), ["STOP", "Send me the new prints"]);
  let h = await home();
  assert.deepEqual([h.counts.answered, h.counts.Hot, h.counts.Stop], [2, 1, 1]);

  at(6 * DAY + 5000);
  assert.equal((await home()).due, 1);
  assert.deepEqual(await call("POST", "/parties/change", { who: { view: "answered", group: "", q: "" }, change: { engagement: "Warm" } }), { done: 1 });
  assert.equal((await party(2))!.optedOut, true);
  await call("POST", "/send");
  await runMarketing(deps);
  assert.deepEqual(sentTo().slice(3).sort(), ["1 week_2 Ashaben", "3 week_2 Chandbhai"]);
  h = await home();
  assert.equal(h.due, 0);
});

test("a bot's own mark for an answer wins over Hot", async () => {
  await ready();
  await call("POST", "/send");
  await runMarketing(deps);
  await Bot.create({ name: "Marks", active: true, flow: flow([start("Later please"), box("s", "save", { to: "contact", field: "engagement", value: "Cold" })], "start/row:r1>s") });
  await writes(3, "Later please");
  await writes(1, "Yes please");
  assert.deepEqual([(await party(3))!.engagement, (await party(3))!.marketing!.answer, (await party(1))!.engagement], ["Cold", "Later please", "Hot"]);
});

test("what WhatsApp refuses is shown, tried again, and left out after three failures", async () => {
  await ready();
  world.refuse = (to) => (to.phone === "919800000001" ? new MetaError("Message undeliverable", 131026) : null);
  for (let week = 0; week < 4; week++) {
    at(week * 7 * DAY + 1000);
    await call("POST", "/send");
    await runMarketing(deps);
  }
  let p = (await party(1))!.marketing!;
  assert.deepEqual([p.sent, p.got.length, p.fails, p.lastAt], [0, 0, 3, null]);
  assert.match(p.problem!, /undeliverable/i);
  assert.equal(await Message.countDocuments({ status: "failed" }), 3);
  assert.equal((await home()).counts.problem, 1);

  world.refuse = () => null;
  await call("POST", "/parties/change", { who: { ids: [String((await party(1))!._id)] }, change: { ok: true } });
  await call("POST", "/send");
  await runMarketing(deps);
  p = (await party(1))!.marketing!;
  assert.deepEqual([p.sent, p.problem], [1, null]);
});

test("a failure that comes later takes the message back", async () => {
  await ready();
  await call("POST", "/send");
  await runMarketing(deps);
  const out = (await Message.findOne({ contactId: (await party(1))!._id }))!;
  await status(out.waMessageId!, "failed", 131049);
  await status(out.waMessageId!, "failed", 131049);
  let p = (await party(1))!.marketing!;
  assert.deepEqual([p.sent, p.got.length, p.fails, !!p.problem], [0, 0, 1, true]);
  at(7 * DAY);
  await call("POST", "/send");
  await runMarketing(deps);
  assert.ok(sentTo().slice(3).includes("1 week_1 Ashaben"), "the same message again");
  await status((await Message.findOne({ contactId: (await party(1))!._id, status: "sent" }))!.waMessageId!, "delivered");
  p = (await party(1))!.marketing!;
  assert.deepEqual([p.sent, p.fails, p.problem], [1, 0, null]);
});

test("a problem of the whole account ends the day, and a short one only waits", async () => {
  await ready();
  world.refuse = () => new MetaError("Access token has expired", 190);
  await call("POST", "/send");
  await runMarketing(deps);
  let h = await home();
  assert.deepEqual([h.running, h.last, h.counts.reached, h.counts.problem], [null, { at: clock.toISOString(), sent: 0, failed: 0 }, 0, 0]);
  assert.match(h.problem!, /token/i);
  assert.equal(await Message.countDocuments(), 0);

  let calls = 0;
  world.refuse = () => (++calls === 1 ? new MetaError("Too many messages", 130429) : null);
  await call("POST", "/send");
  await runMarketing(deps);
  assert.deepEqual([(await home()).running, world.sent.length], [{ done: 1 }, 0]);
  await runMarketing(deps);
  h = await home();
  assert.deepEqual([h.running, h.last!.sent, h.last!.failed, h.problem, h.due], [null, 2, 1, null, 1]);
});

test("a crash or an unclear end never sends a message twice", async () => {
  await ready();
  world.refuse = (to) => (to.phone === "919800000001" ? new TypeError("fetch failed") : null);
  await call("POST", "/send");
  await runMarketing(deps);
  assert.deepEqual([(await party(1))!.marketing!.sent, !!(await party(1))!.marketing!.problem], [1, true]);
  // As if the notes about it had been lost.
  await Contact.updateMany({}, { $set: { "marketing.got": [], "marketing.sent": 0, "marketing.lastAt": null, "marketing.triedAt": null } });
  world.refuse = () => null;
  const before = world.sent.length;
  at(DAY);
  await call("POST", "/send");
  await runMarketing(deps);
  assert.equal(world.sent.length, before);
});

test("off and stop end the sending at once, and a day that the server missed is left out", async () => {
  await ready();
  await call("POST", "/active", { active: true });
  at(3 * 3600_000);
  await runMarketing(deps);
  let h = await home();
  assert.deepEqual([world.sent.length, h.running], [0, null]);
  assert.match(h.problem!, /not running on 5 Jan 2027 at 11:30 am/);
  await call("POST", "/send");
  h = await call<MarketingHome>("POST", "/stop");
  assert.deepEqual([h.running, h.active, h.last!.sent], [null, true, 0]);
  await call("POST", "/send");
  assert.equal((await api(cookie, "POST", "/api/marketing/send")).status, 409);
  h = await call<MarketingHome>("POST", "/active", { active: false });
  assert.deepEqual([h.running, h.active, h.nextAt], [null, false, null]);
  await runMarketing(deps);
  assert.equal(world.sent.length, 0);
});

test("the order can change on the way, and a rejected message is passed over", async () => {
  await ready();
  await call("POST", "/send");
  await runMarketing(deps);
  const { groups, messages } = await home();
  const id = (name: string) => messages.find((m) => m.name === name)!.id;
  const extra = await Template.create({ name: "week_0", language: "en", category: "MARKETING", status: "Rejected", content: { ...messages[0]!.content } });
  await call("PUT", "/groups/A", { about: groups.A.about, order: [String(extra._id), id("week_2"), id("week_1")] });
  at(7 * DAY);
  await call("POST", "/send");
  await runMarketing(deps);
  assert.ok(sentTo().slice(3).includes("1 week_2 Ashaben"));
  const two = await Template.create({ name: "two", language: "en", category: "MARKETING", content: { ...messages[0]!.content, body: "Dear {{1}} of {{2}}, hello." } });
  assert.equal((await api(cookie, "PUT", "/api/marketing/groups/A", { about: "", order: [String(two._id)] })).status, 422);
});

test("a change needs picked parties or a view, and the role to do it", async () => {
  await ready();
  const change = (who: object, as = cookie) => api(as, "POST", "/api/marketing/parties/change", { who, change: { ok: false } });
  assert.equal((await change({ ids: [] })).status, 400);
  assert.equal((await change({})).status, 400);
  assert.equal((await home()).counts.allowed, 3);
  assert.deepEqual((await change({ view: "allowed", group: "A", q: "" })).body, { done: 1 });
  assert.equal((await parties("chand")).total, 1);
  const sales = await login("Sales");
  assert.equal((await api(sales.cookie, "GET", "/api/marketing")).status, 403);
  assert.equal((await change({ view: "all", group: "", q: "" }, sales.cookie)).status, 403);
  assert.equal(await Series.countDocuments(), 1);
});
