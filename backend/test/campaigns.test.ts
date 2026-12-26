import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { emptyTemplate } from "../../shared/template.ts";
import { Activity, Campaign, Contact, Message, Receiver, SheetRow, Template, type CampaignFields } from "../src/models.ts";
import { runCampaigns } from "../src/services/campaigns.ts";
import { handleMessage, handleStatus, type Deps } from "../src/services/conversation.ts";
import { costsSince } from "../src/services/costs.ts";
import type { IncomingMessage } from "../src/whatsapp/inbound.ts";
import { MetaError } from "../src/whatsapp/graph.ts";
import { useApp } from "./app.ts";

const { api, login, upload, world, deps } = useApp();
const fast = { batch: 3, everyMs: 0 };
const run = (d: Deps = deps, stop?: () => boolean) => runCampaigns(d, stop, fast);
const later = (minutes: number): Deps => ({ ...deps, now: () => new Date(Date.now() + minutes * 60_000) });

let cookie = "", by = "", templateId = "";
beforeEach(async () => {
  ({ cookie, id: by } = await login("MIS"));
  templateId = String((await Template.create({ name: "new_silks", language: "en", category: "MARKETING", status: "Approved", content: { ...emptyTemplate(), body: "Hello {{1}}, look.", buttons: [{ kind: "reply", text: "Visit", value: "" }] } }))._id);
});
const people = (n: number, extra: object = {}) => Contact.create(Array.from({ length: n }, (_, i) => ({ phone: `91980000000${i}`, name: `P${i}`, ...extra })));
const values = { "body:1": { field: "name", text: "" } };
const make = (change: Partial<CampaignFields> = {}) => Campaign.create({ name: "Diwali", templateId, templateName: "new_silks", audience: { kind: "all" }, values, createdBy: by, status: "Running", startedAt: new Date(), ...change } as CampaignFields);
const states = async (field: "status" | "error" = "status") => (await Receiver.find().populate<{ contactId: { phone: string } }>("contactId", "phone").lean()).sort((a, b) => a.contactId.phone.localeCompare(b.contactId.phone)).map((r) => r[field]);
const reload = async (c: { _id: unknown }) => (await Campaign.findById(c._id))!;

test("everyone gets it once, with their own name, and who said stop does not", async () => {
  await people(7);
  await Contact.updateOne({ phone: "919800000003" }, { optedOut: true });
  await Contact.updateOne({ phone: "919800000004" }, { name: "" });
  const c = await make();
  await run();
  await run();
  assert.equal(world.sent.length, 5);
  assert.deepEqual(world.sent.find((s) => s.to.phone === "919800000000")!.content, { template: { name: "new_silks", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "P0" }] }] } });
  assert.deepEqual(await states(), ["sent", "sent", "sent", "skipped", "skipped", "sent", "sent"]);
  assert.deepEqual((await states("error")).filter(Boolean), ["They asked for no offers", "Nothing to put into {{1}}"]);
  assert.equal((await reload(c)).status, "Done");
  const message = (await Message.findOne({ contactId: (await Contact.findOne({ phone: "919800000000" }))!._id }))!;
  assert.deepEqual([message.kind, message.text, message.options], ["template", "Hello P0, look.", ["Visit"]]);
});

test("a utility message also reaches who said stop to offers", async () => {
  await people(1, { optedOut: true });
  await Template.updateOne({ _id: templateId }, { category: "UTILITY" });
  await make();
  await run();
  assert.equal(world.sent.length, 1);
});

test("too fast: tried again later. Enough offers for this party: not tried again", async () => {
  await people(2);
  const c = await make();
  world.refuse = (to) => new MetaError("No", to.phone === "919800000000" ? 130429 : 131049);
  await run();
  assert.deepEqual(await states(), ["waiting", "failed"]);
  // What will go out later is not in the chat yet.
  assert.equal(await Message.countDocuments(), 1);
  world.refuse = () => null;
  await run();
  assert.equal(world.sent.length, 0);
  await run(later(2));
  assert.deepEqual([world.sent.length, await states()], [1, ["sent", "failed"]]);
  assert.equal((await reload(c)).status, "Done");
});

test("a party that WhatsApp keeps slowing down is given up in the end", async () => {
  await people(1);
  await make();
  world.refuse = () => new MetaError("Too fast", 130429);
  for (const minutes of [0, 5, 15, 40, 90]) await run(later(minutes));
  assert.deepEqual([await states(), (await Receiver.findOne())!.tries], [["failed"], 4]);
});

test("a payment problem pauses the campaign, and going on loses nobody", async () => {
  await people(5);
  const c = await make();
  world.refuse = () => (world.sent.length < 2 ? null : new MetaError("Payment method missing", 131042));
  await run();
  const paused = await reload(c);
  assert.deepEqual([paused.status, paused.problem], ["Paused", "Payment method missing"]);
  assert.ok((await states()).filter((s) => s === "waiting").length >= 1);
  world.refuse = () => null;
  assert.equal((await api(cookie, "POST", `/api/campaigns/${c._id}/resume`)).status, 200);
  await run();
  assert.deepEqual([world.sent.length, new Set(world.sent.map((s) => s.to.phone)).size, (await reload(c)).status], [5, 5, "Done"]);
});

test("a restart carries on, without a second message to those who may have got it", async () => {
  await people(5);
  const c = await make();
  let rounds = 0;
  await run(deps, () => rounds++ > 1);
  assert.equal(world.sent.length, 3);
  // This one was being sent when the server stopped.
  await Receiver.updateOne({ status: "waiting" }, { status: "sending", triedAt: new Date(Date.now() - 10 * 60_000) });
  await run();
  assert.equal(world.sent.length, 4);
  assert.equal((await Receiver.findOne({ status: "failed" }))!.error, "The server stopped during this send. It may have arrived, so it was not sent again.");
  assert.equal((await reload(c)).status, "Done");
});

test("the report: delivered, read, answers, taps, reasons and cost", async () => {
  await people(4);
  const c = await make();
  await run();
  const id = (phone: string) => world.sent.find((s) => s.to.phone === phone)!.id;
  const status = (phone: string, s: "delivered" | "read" | "failed", extra = {}) => handleStatus({ type: "status", id: id(phone), status: s, error: null, billing: { kind: "marketing", charged: true }, ...extra });
  await status("919800000000", "read");
  await status("919800000000", "delivered");
  await status("919800000001", "delivered");
  await status("919800000002", "failed", { error: "Not on WhatsApp (131026)", billing: null });
  const says = (phone: string, said: IncomingMessage["said"], extra: Partial<IncomingMessage> = {}) => handleMessage({ type: "message", id: `in${Math.random()}`, phone, waUserId: null, name: null, at: new Date(), said, ...extra }, deps);
  await says("919800000000", { kind: "button", text: "Visit" }, { replyTo: id("919800000000") });
  await says("919800000000", { kind: "text", text: "Thanks" });
  await says("919800000001", { kind: "text", text: "How much?" });

  const report = (await api(cookie, "GET", `/api/campaigns/${c._id}`)).body;
  assert.deepEqual(report.counts, { total: 4, waiting: 0, sent: 3, delivered: 2, read: 1, replied: 2, failed: 1, skipped: 0 });
  assert.deepEqual([report.taps, report.reasons], [[{ text: "Visit", count: 1, row: null }], [{ text: "Not on WhatsApp (131026)", count: 1 }]]);
  assert.equal(Math.round(report.cost * 10_000), 17262);
  const replied = (await api(cookie, "GET", `/api/campaigns/${c._id}/receivers?show=replied`)).body.items;
  assert.deepEqual(replied.map((r: { reply: string; tapped: string }) => [r.reply, r.tapped]).sort(), [["How much?", ""], ["Visit", "Visit"]]);

  const costs = await costsSince(new Date(Date.now() - 1e6));
  assert.deepEqual([costs.kinds.map((k) => [k.kind, k.charged, k.free]), costs.campaigns.map((x) => [x.name, x.count])], [[["marketing", 2, 0]], [["Diwali", 2]]]);
  const row = (body: object) => api(cookie, "POST", `/api/campaigns/${c._id}/sheet`, body);
  assert.equal((await row({ link: "x".repeat(30), tab: "Campaigns" })).status, 200);
  assert.deepEqual((await SheetRow.findOne())!.cells.slice(1).map((x) => x.value), ["Diwali", "4", "3", "2", "1", "2", "1"]);

  // Following up with those who did not answer.
  const count = async (result: string) => (await api(cookie, "POST", "/api/campaigns/audience", { audience: { kind: "campaign", campaignId: String(c._id), result }, category: "MARKETING" })).body.count;
  assert.deepEqual([await count("noReply"), await count("replied"), await count("unread"), await count("failed")], [1, 2, 1, 1]);
});

test("from draft to sent, through the API", async () => {
  await people(2);
  const body = { name: "Diwali", templateId, audience: { kind: "all" }, values, fileId: null };
  assert.deepEqual((await api(cookie, "POST", "/api/campaigns/audience", { audience: body.audience, category: "MARKETING" })).body, { count: 2, optedOut: 0, rate: 0.8631 });
  assert.equal((await api(cookie, "POST", "/api/campaigns/test", { ...body, phone: "98000 00001" })).status, 200);
  assert.equal(world.sent.length, 1);
  const { id } = (await api(cookie, "POST", "/api/campaigns", { ...body, values: {} })).body;
  const url = `/api/campaigns/${id}`;
  assert.match((await api(cookie, "POST", `${url}/start`, { at: null })).body.error, /\{\{1\}\}/);
  assert.equal((await api(cookie, "PUT", url, body)).status, 200);
  assert.equal((await api(cookie, "POST", `${url}/start`, { at: new Date(Date.now() - 1000).toISOString() })).status, 422);
  assert.equal((await api(cookie, "POST", `${url}/start`, { at: new Date(Date.now() + 3600_000).toISOString() })).status, 200);
  assert.equal((await api(cookie, "PUT", url, body)).status, 409);
  await run();
  assert.equal(world.sent.length, 1);
  await run(later(61));
  assert.equal(world.sent.length, 3);
  assert.deepEqual((await api(cookie, "GET", "/api/campaigns")).body.map((c: { status: string; counts: { sent: number } }) => [c.status, c.counts.sent]), [["Done", 2]]);
  assert.equal((await api(cookie, "DELETE", url)).status, 409);
  assert.equal((await Activity.findOne())!.text, "Scheduled the campaign Diwali");
  const sales = await login("Sales");
  assert.equal((await api(sales.cookie, "GET", "/api/campaigns")).status, 403);
});

test("stopping ends it for good, and an unapproved template never starts", async () => {
  await people(5);
  const c = await make();
  let rounds = 0;
  await run(deps, () => rounds++ > 1);
  assert.equal((await api(cookie, "POST", `/api/campaigns/${c._id}/stop`)).status, 200);
  await run();
  assert.equal(world.sent.length, 3);
  assert.deepEqual((await api(cookie, "GET", `/api/campaigns/${c._id}`)).body.counts.skipped, 2);
  assert.equal((await api(cookie, "POST", `/api/campaigns/${c._id}/resume`)).status, 409);
  await Template.updateOne({ _id: templateId }, { status: "Paused" });
  const second = await make();
  await run();
  assert.match((await reload(second)).problem!, /not approved/);
  assert.equal((await api(cookie, "POST", `/api/campaigns/${second._id}/resume`)).status, 422);
});

test("a picture goes to WhatsApp once for the whole campaign", async () => {
  await people(4);
  await Template.updateOne({ _id: templateId }, { "content.header": { kind: "image", text: "" } });
  const file = (await upload(cookie, "silk.png", "image/png")).body.id;
  const body = { name: "Pictures", templateId, audience: { kind: "all" }, values, fileId: null };
  const { id } = (await api(cookie, "POST", "/api/campaigns", body)).body;
  assert.match((await api(cookie, "POST", `/api/campaigns/${id}/start`, { at: null })).body.error, /picture/);
  await api(cookie, "PUT", `/api/campaigns/${id}`, { ...body, fileId: file });
  await api(cookie, "POST", `/api/campaigns/${id}/start`, { at: null });
  await run();
  assert.deepEqual([world.uploads.length, world.sent.length], [1, 4]);
  const chat = (await api(cookie, "GET", `/api/chats/${(await Contact.findOne())!._id}`)).body;
  assert.equal(chat.messages[0].file.mime, "image/png");
  assert.equal((await api(cookie, "GET", chat.messages[0].file.url)).body, "data");
});
