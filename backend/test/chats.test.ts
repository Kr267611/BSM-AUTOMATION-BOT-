import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyTemplate } from "../../shared/template.ts";
import { Bot, Contact, File, Message, SavedReply, Session, Template } from "../src/models.ts";
import { handleMessage } from "../src/services/conversation.ts";
import { MetaError } from "../src/whatsapp/graph.ts";
import { useApp } from "./app.ts";
import { box, flow, start } from "./helpers.ts";

const { api, login, upload, world, deps } = useApp();
const writes = (text: string, extra: object = {}) => handleMessage({ type: "message", id: `in${Math.random()}`, phone: "919800000001", waUserId: null, name: "Ravi", at: new Date(), said: { kind: "text", text }, ...extra }, deps);
const ravi = async () => (await Contact.findOne({ phone: "919800000001" }))!;

test("a person answers: the bot steps back, and the chat is read", async () => {
  const { cookie } = await login("CRM", "crm@example.com");
  await Bot.create({ name: "Ask", active: true, flow: flow([start("complaint"), box("q", "question", { text: "Area?", answer: "text" }), box("m", "message", { text: "Noted" })], "start/row:r1>q", "q>m") });
  await writes("complaint");
  await Contact.updateMany({}, { assignedTo: (await api(cookie, "GET", "/api/me")).body.id });
  assert.equal((await ravi()).unread, 1);
  assert.equal((await api(cookie, "GET", "/api/chats?show=unread")).body.items.length, 1);
  const url = `/api/chats/${(await ravi())._id}`;
  const chat = (await api(cookie, "POST", `${url}/reply`, { text: "Hello, I am looking into it." })).body;
  assert.deepEqual(chat.messages.map((m: { by: string | null; text: string }) => [m.by, m.text]), [[null, "complaint"], ["Ask", "Area?"], ["CRM", "Hello, I am looking into it."]]);
  assert.ok(new Date(chat.openUntil) > new Date(Date.now() + 23 * 3600_000));
  assert.deepEqual([await Session.countDocuments(), (await ravi()).unread, chat.contact.handedOver], [0, 0, true]);
  await writes("Weaving");
  assert.equal(world.sent.length, 2);
  assert.equal((await api(cookie, "GET", "/api/chats?show=waiting")).body.items.length, 1);
  await api(cookie, "POST", `${url}/read`);
  assert.equal((await ravi()).unread, 0);
});

test("a failed reply is shown, not hidden", async () => {
  const { cookie } = await login("Admin");
  await writes("hi");
  world.refuse = () => new MetaError("Too long", 100);
  const { body } = await api(cookie, "POST", `/api/chats/${(await ravi())._id}/reply`, { text: "Hello" });
  assert.deepEqual([body.messages[1].status, body.messages[1].error], ["failed", "Too long"]);
});

test("after 24 hours only a template goes out, and no offers to who said stop", async () => {
  const { cookie } = await login("Admin");
  const c = await Contact.create({ phone: "919800000001", name: "Ravi", lastInboundAt: new Date(Date.now() - 25 * 3600_000), optedOut: true });
  const t = await Template.create({ name: "hello", language: "en", category: "MARKETING", status: "Approved", content: { ...emptyTemplate(), body: "Hello {{1}}, still there?" } });
  const url = `/api/chats/${c._id}/reply`;
  assert.match((await api(cookie, "POST", url, { text: "Hi" })).body.error, /only a template/);
  const template = { templateId: String(t._id), values: { "body:1": { field: "name", text: "" } } };
  assert.match((await api(cookie, "POST", url, template)).body.error, /no offers/);
  await Template.updateOne({}, { category: "UTILITY" });
  const { body } = await api(cookie, "POST", url, template);
  assert.deepEqual([body.messages.length, body.messages[0].text, body.openUntil], [1, "Hello Ravi, still there?", null]);
  await Template.updateOne({}, { status: "Paused" });
  assert.equal((await api(cookie, "POST", url, template)).status, 422);
});

test("files: sent, received, and seen only by who may see the chat", async () => {
  const [admin, sales] = [await login("Admin"), await login("Sales")];
  await writes("", { said: { kind: "media", text: "see" }, file: { waId: "wa1", mime: "image/jpeg", name: "" } });
  const contact = await ravi();
  assert.equal((await upload(admin.cookie, "x.html", "text/html")).status, 415);
  assert.equal((await upload(admin.cookie, "x.pdf", "application/pdf", "")).status, 400);
  const pdf = await upload(admin.cookie, "रेट list.pdf", "application/pdf");
  const { body } = await api(admin.cookie, "POST", `/api/chats/${contact._id}/reply`, { fileId: pdf.body.id, caption: "Rates" });
  assert.deepEqual((world.sent[0]!.content as { file: object }).file, { kind: "document", waId: body.messages[1].file && (await Message.findOne({ direction: "out" }))!.file!.waId, caption: "Rates", name: "रेट list.pdf" });
  const [theirs, ours] = body.messages.map((m: { file: { url: string } }) => m.file.url);
  assert.equal((await api(admin.cookie, "GET", theirs)).body, "photo");
  const got = await api(admin.cookie, "GET", ours);
  assert.deepEqual([got.body, got.headers.get("content-type"), got.headers.get("content-disposition")!.startsWith("inline")], ["data", "application/pdf", true]);
  assert.equal((await api(sales.cookie, "GET", theirs)).status, 404);
  assert.equal((await api("", "GET", theirs)).status, 401);
  // The copy that a chat keeps is not open to everyone through the team's own files.
  const own = await File.create({ name: "x", mime: "image/jpeg", data: Buffer.from("x") });
  assert.equal((await api(sales.cookie, "GET", `/api/uploads/${own._id}`)).status, 404);
  const page = await Message.create({ contactId: contact._id, direction: "in", kind: "media", status: "received", at: new Date(), file: { fileId: own._id, mime: "text/html", name: "x.html" } });
  await File.updateOne({ _id: own._id }, { mime: "text/html" });
  const html = await api(admin.cookie, "GET", `/api/files/${page._id}`);
  assert.deepEqual([html.headers.get("content-type"), html.headers.get("content-disposition")!.startsWith("attachment")], ["application/octet-stream", true]);
});

test("giving a chat to someone", async () => {
  const [admin, sales] = [await login("Admin"), await login("Sales")];
  await writes("hi");
  const url = `/api/chats/${(await ravi())._id}/assign`;
  assert.equal((await api(sales.cookie, "POST", url, { userId: sales.id })).status, 403);
  assert.equal((await api(admin.cookie, "POST", url, { userId: sales.id })).status, 200);
  assert.equal((await api(sales.cookie, "GET", "/api/chats?show=mine")).body.items.length, 1);
  assert.equal((await api(admin.cookie, "POST", url, { userId: null })).status, 200);
  assert.equal((await api(sales.cookie, "GET", "/api/chats")).body.items.length, 0);
});

test("saved replies: everyone uses them, some change them", async () => {
  const [mis, crm] = [await login("MIS"), await login("CRM")];
  const made = await api(mis.cookie, "POST", "/api/replies", { name: "Address", text: "We are at …" });
  assert.equal(made.status, 201);
  assert.deepEqual((await api(crm.cookie, "GET", "/api/replies")).body, [{ id: made.body.id, name: "Address", text: "We are at …" }]);
  assert.equal((await api(crm.cookie, "DELETE", `/api/replies/${made.body.id}`)).status, 403);
  assert.equal((await api(mis.cookie, "DELETE", `/api/replies/${made.body.id}`)).status, 200);
  assert.equal(await SavedReply.countDocuments(), 0);
});

test("the ready-made complaint bot, from the first word to a complaint with its photo", async () => {
  const [admin, crm] = [await login("Admin"), await login("CRM")];
  const bot = (await api(admin.cookie, "POST", "/api/bots", { name: "Complaint desk", start: "complaints" })).body;
  assert.equal((await api(admin.cookie, "POST", `/api/bots/${bot.id}/active`, { active: true })).status, 200);
  for (const t of ["I have a complaint", "Weaving", "12", "Mechanical", "The loom stops", "Yes"]) await writes(t);
  assert.match(world.texts().at(-1)!, /send the photo/);
  await writes("", { said: { kind: "media", text: "" }, file: { waId: "v1", mime: "audio/ogg; codecs=opus", name: "" } });
  await writes("", { said: { kind: "media", text: "" }, file: { waId: "p1", mime: "image/jpeg", name: "" } });
  assert.match(world.texts().at(-1)!, /Thank you, Ravi. Your complaint number is C-0001/);
  const { items, counts } = (await api(crm.cookie, "GET", "/api/complaints")).body;
  assert.deepEqual([items[0].no, items[0].area, items[0].machineNo, items[0].category, items[0].issue], ["C-0001", "Weaving", "12", "Mechanical", "The loom stops"]);
  assert.deepEqual(counts, { Open: 1, "In progress": 0, Closed: 0 });
  assert.equal(await File.countDocuments(), 1);
  // CRM may see the photo with the complaint, though the chat itself is not theirs.
  assert.equal((await api(crm.cookie, "GET", items[0].photo)).body, "photo");
  assert.match((await api(admin.cookie, "GET", "/api/home")).body.alerts[0].text, /New complaint C-0001 from Ravi: Weaving, machine 12/);
  assert.deepEqual((await api(admin.cookie, "GET", `/api/chats/${(await ravi())._id}`)).body.complaints.map((c: { no: string }) => c.no), ["C-0001"]);
});

test("the ready-made welcome bot: from Hi to the team, and again when the party greets the next time", async () => {
  const { cookie } = await login("Admin");
  const bot = (await api(cookie, "POST", "/api/bots", { name: "Welcome desk", start: "welcome" })).body;
  assert.equal((await api(cookie, "POST", `/api/bots/${bot.id}/active`, { active: true })).status, 200);
  for (const t of ["Hi", "My running order", "L-204"]) await writes(t);
  assert.match(world.texts().at(-1)!, /^Thank you\. Our team will reply/);
  assert.ok((await ravi()).handoverUntil! > new Date());
  const sent = world.sent.length;
  await writes("Is it ready?");
  assert.equal(world.sent.length, sent);
  for (const t of ["hello", "Complaint", "Shade is not right"]) await writes(t);
  assert.match(world.texts().at(-1)!, /^Your complaint number is C-0001/);
  assert.equal((await api(cookie, "GET", "/api/complaints")).body.items[0].issue, "Shade is not right");
});

test("working on complaints", async () => {
  const [crm, sales] = [await login("CRM"), await login("Sales")];
  await writes("hi");
  const contactId = String((await ravi())._id);
  assert.equal((await api(sales.cookie, "POST", "/api/complaints", { contactId, area: "", machineNo: "", category: "", issue: "x" })).status, 403);
  assert.equal((await api(crm.cookie, "POST", "/api/complaints", { contactId, area: "", machineNo: "", category: "", issue: "" })).status, 422);
  const made = (await api(crm.cookie, "POST", "/api/complaints", { contactId, area: "Office", machineNo: "", category: "", issue: "Printer" })).body;
  const url = `/api/complaints/${made.id}`;
  assert.equal((await api(sales.cookie, "PATCH", url, { status: "Closed" })).status, 403);
  await api(crm.cookie, "PATCH", url, { note: "Called them", assignedTo: sales.id });
  const closed = (await api(crm.cookie, "PATCH", url, { status: "Closed" })).body;
  assert.deepEqual([closed.status, closed.assignedTo, closed.notes[0].by, closed.notes[0].text, !!closed.closedAt], ["Closed", sales.id, "CRM", "Called them", true]);
  assert.equal((await api(crm.cookie, "PATCH", url, { status: "Open" })).body.closedAt, null);
  const list = async (q: string) => (await api(sales.cookie, "GET", `/api/complaints?${q}`)).body.items.length;
  assert.deepEqual([await list("q=ravi"), await list("q=printer"), await list("q=nothing"), await list("status=Closed"), await list("status=Open")], [1, 1, 0, 0, 1]);
});
