/** n8n sends through this app, hears the answers, and its workflows can be looked at here. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { DEFAULT_ACCESS } from "../../shared/access.ts";
import type { Chat, Hook as HookRow } from "../../shared/api.ts";
import type { ConnectionList } from "../../shared/connection.ts";
import type { N8nFull, N8nHome, N8nList } from "../../shared/n8n.ts";
import { emptyTemplate } from "../../shared/template.ts";
import type { Out } from "../src/engine/run.ts";
import { Bot, Contact, Hook, HookCall, Message, RoleAccess, Template, WebhookLog } from "../src/models.ts";
import { runHookCalls } from "../src/services/hooks.ts";
import { processCall } from "../src/services/webhooks.ts";
import { MetaError } from "../src/whatsapp/graph.ts";
import { useApp } from "./app.ts";
import { box, flow } from "./helpers.ts";

const app = useApp();
const { api, login, world, deps } = app;
const N8N = "https://mill.app.n8n.example.com", ANSWERS = `${N8N}/webhook/answers`, PHONE = "919800000001";
const usual = world.answer, atStart = { account: deps.account, sender: deps.sender };
let cookie = "", key = "";
beforeEach(async () => {
  world.answer = usual;
  Object.assign(deps, atStart);
  ({ cookie } = await login("Admin"));
  key = (await connect("")).link!.key;
});

async function connect(answers: string) {
  const { status, body } = await api(cookie, "PUT", "/api/n8n/link", { answers });
  assert.equal(status, 200, JSON.stringify(body));
  return body as N8nHome;
}
const home = async (as = cookie) => (await api(as, "GET", "/api/n8n")).body as N8nHome;
async function call(path: string, body: unknown, withKey: string | null = key) {
  const res = await fetch(`${app.base}/webhooks/n8n/${path}`, { method: "POST", headers: { "content-type": "application/json", ...(withKey === null ? {} : { "x-app-key": withKey }) }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() as Record<string, string | boolean> };
}
const send = (body: object, withKey?: string | null) => call("send", { phone: PHONE, ...body }, withKey);
const approved = (more = {}) => Template.create({
  name: "week_1", language: "en", category: "MARKETING", status: "Approved", metaId: "t1",
  content: { ...emptyTemplate(), body: "Dear {{1}}, we miss you.", samples: { "body:1": "Ravi" }, buttons: [{ kind: "reply", text: "Yes, call me", value: "" }] }, ...more,
});
/** A message from the party, as Meta sends it. */
async function party(message: object, from = PHONE) {
  const id = `w${Math.random()}`;
  const raw = { entry: [{ changes: [{ value: { contacts: [], messages: [{ from, id, timestamp: String(Math.floor(Date.now() / 1000)), ...message }] } }] }] };
  await processCall(String((await WebhookLog.create({ source: "meta", raw }))._id), deps);
}
const writes = (body: string, from?: string) => party({ type: "text", text: { body } }, from);
const taps = (text: string, replyTo: string) => party({ type: "button", button: { text, payload: text }, context: { id: replyTo } });
/** What n8n hears. */
async function heard(status = 200) {
  const got: { url: string; headers: Record<string, string>; body: { event: string; data: { text: string; kind: string; chat: string; contact: Record<string, string> } } }[] = [];
  await runHookCalls(new Date(), (async (url: string, init: { headers: Record<string, string>; body: string }) => { got.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return { ok: status === 200, status }; }) as never);
  return got;
}

test("n8n sends a template by its name, and the message is in the chat", async () => {
  await approved();
  const { status, body } = await send({ name: "Ravi Fabrics", template: "week_1", values: ["Ravibhai"] });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual([body.ok, body.again], [true, undefined]);
  const { to, content } = world.sent[0]!;
  assert.equal(to.phone, PHONE);
  assert.deepEqual((content as { template: object }).template, { name: "week_1", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Ravibhai" }] }] });

  const contact = (await Contact.findOne({ phone: PHONE }))!;
  assert.equal(contact.name, "Ravi Fabrics");
  assert.equal(body.chat, `https://bot.example.com/chats/${contact._id}`);
  const chat = (await api(cookie, "GET", `/api/chats/${contact._id}`)).body as Chat;
  assert.deepEqual(chat.messages.map((m) => [m.by, m.text, m.options, m.status]), [["n8n", "Dear Ravibhai, we miss you.", ["Yes, call me"], "sent"]]);
  const { messages, link } = await home();
  assert.deepEqual(messages!.map((m) => [m.contactName, m.status, m.error]), [["Ravi Fabrics", "sent", null]]);
  assert.ok(link!.heardAt && !link!.refused);
});

test("a number may come in any form, with or without 91", async () => {
  await approved();
  for (const phone of ["98000 00001", "+91-98000-00001", 9800000001]) assert.equal((await send({ phone, template: "week_1", values: ["Ravi"] })).status, 200);
  assert.deepEqual(world.sent.map((s) => s.to.phone), [PHONE, PHONE, PHONE]);
  assert.equal(await Contact.countDocuments(), 1);
});

test("without the right key nothing happens", async () => {
  await approved();
  for (const wrong of [null, "", "x", `${key}x`]) assert.equal((await send({ template: "week_1", values: ["Ravi"] }, wrong)).status, 401);
  assert.equal((await call("template", { name: "a", text: "b" }, "x")).status, 401);
  assert.deepEqual([world.sent.length, await Contact.countDocuments()], [0, 0]);

  // A new key stops the old one.
  const old = key;
  key = ((await api(cookie, "POST", "/api/n8n/link/key")).body as N8nHome).link!.key;
  assert.notEqual(key, old);
  assert.equal((await send({ template: "week_1", values: ["Ravi"] }, old)).status, 401);
  assert.equal((await send({ template: "week_1", values: ["Ravi"] })).status, 200);

  assert.equal((await api(cookie, "DELETE", "/api/n8n/link")).status, 200);
  assert.equal((await send({ template: "week_1", values: ["Ravi"] })).status, 401);
  assert.deepEqual(((h) => [h.connected, h.link])(await home()), [false, null]);
});

test("a refusal says what is wrong, in a sentence", async () => {
  const says = async (body: object, status: number, why: RegExp) => {
    const res = await send(body);
    assert.equal(res.status, status, JSON.stringify(res.body));
    assert.match(String(res.body.error), why);
  };
  await says({ template: "week_1" }, 404, /no template "week_1" in the app/);
  const t = await approved({ status: "Pending" });
  await says({ template: "week_1", values: ["Ravi"] }, 409, /Meta has not approved "week_1" yet/);
  await t.set({ status: "Approved" }).save();
  await says({ template: "week_1" }, 422, /Nothing to put into \{\{1\}\}/);
  await says({ phone: "12", template: "week_1", values: ["Ravi"] }, 422, /"12" is not a full phone number/);
  await says({ phone: "" , text: "Hi" }, 422, /no number for the party/);
  await says({}, 400, /template or a text/);
  await says({ template: "week_1", text: "Hi" }, 400, /template or a text/);
  await says({ text: "Hello" }, 409, /more than 24 hours ago, so only a template/);
  assert.match((await home()).link!.refused!, /only a template/);

  await Contact.updateOne({ phone: PHONE }, { optedOut: true });
  await says({ template: "week_1", values: ["Ravi"] }, 409, /asked for no offers/);
  await Contact.updateOne({ phone: PHONE }, { optedOut: false });
  world.refuse = () => new MetaError("Message undeliverable", 131026);
  await says({ template: "week_1", values: ["Ravi"] }, 409, /undeliverable/);
  assert.equal(world.sent.length, 0);
  deps.sender = { ...deps.sender, ready: false };
  await says({ template: "week_1", values: ["Ravi"] }, 409, /not connected/i);
});

test("a message with the same ref goes out once, and a failed one may be tried again", async () => {
  await approved();
  const once = { template: "week_1", values: ["Ravi"], ref: "week_1 919800000001" };
  world.refuse = () => new MetaError("Message undeliverable", 131026);
  assert.equal((await send(once)).status, 409);
  world.refuse = () => null;
  const [first, ...rest] = await Promise.all([send(once), send(once), send(once)]);
  const all = [first!, ...rest];
  assert.deepEqual(all.map((r) => r.status), [200, 200, 200]);
  assert.equal(all.filter((r) => r.body.again).length, 2);
  assert.equal(new Set(all.map((r) => r.body.id)).size, 1);
  assert.equal(world.sent.length, 1);
  assert.equal((await send({ ...once, ref: "week_2 919800000001" })).body.again, undefined);
  assert.equal(world.sent.length, 2);
});

test("a free text goes out within 24 hours, and can end all offers", async () => {
  await writes("Hello");
  assert.equal((await send({ text: "Thank you. We will call you." })).status, 200);
  assert.equal((await Contact.findOne({ phone: PHONE }))!.optedOut, false);
  assert.equal((await send({ text: "No more offers.", noOffers: true })).status, 200);
  assert.deepEqual(world.texts(), ["Thank you. We will call you.", "No more offers."]);
  const contact = (await Contact.findOne({ phone: PHONE }))!;
  assert.deepEqual([contact.optedOut, contact.engagement, contact.lastMessage], [true, "Stop", "No more offers."]);

  // The wish counts even when the text cannot go out.
  assert.equal((await send({ phone: "919800000002", text: "Bye", noOffers: true })).status, 409);
  assert.equal((await Contact.findOne({ phone: "919800000002" }))!.optedOut, true);
});

test("n8n hears the answers of the parties it wrote to, with the same key", async () => {
  await approved();
  assert.equal((await connect(ANSWERS)).link!.problem, null);
  assert.deepEqual(world.calls.map((c) => [c.method, c.url, c.headers["X-App-Key"], JSON.parse(c.body!).event]), [["POST", ANSWERS, key, "test"]]);
  await send({ template: "week_1", values: ["Ravi"] });
  await writes("What is new?");
  await writes("Hello", "919800000009");
  const got = await heard();
  assert.equal(got.length, 1);
  const { url, headers, body } = got[0]!;
  assert.deepEqual([url, headers["X-App-Key"], body.event, body.data.kind, body.data.text, body.data.contact.phone], [ANSWERS, key, "message.received", "text", "What is new?", PHONE]);
  assert.match(body.data.chat, /^https:\/\/bot\.example\.com\/chats\/[a-f0-9]{24}$/);
  assert.deepEqual([await heard(), (await home()).link!.waiting], [[], 0]);

  // Other programs still get every message, and never the key.
  await api(cookie, "POST", "/api/settings/hooks", { name: "ERP", url: "https://erp.example.com/in", events: ["message.received"] });
  await writes("Hello again", "919800000009");
  const other = await heard();
  assert.deepEqual(other.map((c) => [c.url, c.headers["X-App-Key"], c.body.data.contact.phone]), [["https://erp.example.com/in", undefined, "919800000009"]]);
});

test("what keeps the answers from n8n is said in words, and they are tried again", async () => {
  await approved();
  world.answer = () => ({ status: 404, text: "" });
  assert.match((await connect(ANSWERS)).link!.problem!, /Publish the workflow/);
  world.answer = () => ({ status: 403, text: "" });
  assert.match(((await api(cookie, "POST", "/api/n8n/link/test")).body as N8nHome).link!.problem!, /refused the key/);
  world.answer = usual;
  assert.equal(((await api(cookie, "POST", "/api/n8n/link/test")).body as N8nHome).link!.problem, null);

  await send({ template: "week_1", values: ["Ravi"] });
  await writes("Yes");
  await heard(404);
  const { link } = await home();
  assert.match(link!.problem!, /Publish the workflow/);
  assert.equal(link!.waiting, 1);
  await HookCall.updateMany({}, { nextTryAt: new Date() });
  assert.equal((await heard()).length, 1);
  assert.equal((await home()).link!.problem, null);
});

test("the address for answers must be a public one", async () => {
  for (const answers of ["http://n8n.example.com/x", "https://localhost/x", "https://10.0.0.1/x"]) assert.equal((await api(cookie, "PUT", "/api/n8n/link", { answers })).status, 400);
  assert.equal(world.calls.length, 0);
  assert.equal((await home()).link!.key, key);
});

test("a tap on a button of a message from n8n is left to n8n, and other taps to the bots", async () => {
  const bot = () => Bot.create({ name: "Greets", active: true, flow: flow([box("start", "start", { match: "firstOfDay", rows: [{ id: "r1", words: [] }] }), box("m", "message", { text: "Welcome" })], "start>m") });
  await approved();
  await bot();
  await send({ template: "week_1", values: ["Ravi"] });
  const { id } = world.sent[0]!;
  // Nobody listens in n8n yet, so the bot answers.
  await taps("Yes, call me", id);
  assert.deepEqual(world.texts().slice(1), ["Welcome"]);

  await Contact.updateOne({ phone: PHONE }, { lastInboundAt: null });
  await connect(ANSWERS);
  await taps("Yes, call me", id);
  assert.equal(world.sent.length, 2);
  assert.deepEqual((await heard()).map((c) => [c.body.data.kind, c.body.data.text]), [["button", "Yes, call me"]]);

  // STOP is noted here whoever answers.
  await taps("Stop promotions", id);
  assert.equal((await Contact.findOne({ phone: PHONE }))!.optedOut, true);
  assert.equal(world.sent.length, 2);

  // So is the button for it on a marketing message, and n8n hears that too.
  await Contact.updateOne({ phone: PHONE }, { optedOut: false, optedOutAt: null, engagement: null });
  await taps("Not interested", id);
  assert.deepEqual((await heard()).map((c) => [c.body.data.text, c.body.data.contact.noOffers]), [["Stop promotions", true], ["Not interested", true]]);
  assert.equal((await Contact.findOne({ phone: PHONE }))!.engagement, "Stop");

  // A tap on something that n8n did not send.
  await Contact.updateOne({ phone: "919800000003" }, { lastInboundAt: null });
  await party({ type: "button", button: { text: "Yes" }, context: { id: "someone else's" } }, "919800000003");
  assert.equal((world.sent.at(-1)!.content as Out).text, "Welcome");
  assert.equal(world.sent.at(-1)!.to.phone, "919800000003");
});

test("n8n keeps the texts of the templates, and Meta gets them from here", async () => {
  const body = { name: "week_1", text: "Dear {{1}}, we miss you.", samples: ["Rameshbhai"], footer: "Reply STOP for no more messages.", buttons: ["Yes, call me", "Not interested"] };
  const first = await call("template", body);
  assert.deepEqual([first.status, first.body], [200, { ok: true, status: "Pending" }]);
  const t = (await Template.findOne())!;
  assert.deepEqual([t.name, t.language, t.category, t.content.header.kind, t.content.samples, t.content.buttons.map((b) => b.text)], ["week_1", "en", "MARKETING", "none", { "body:1": "Rameshbhai" }, ["Yes, call me", "Not interested"]]);
  assert.equal(world.submitted.length, 1);

  // What is at Meta stays as it is.
  assert.deepEqual((await call("template", { ...body, text: "Another text for {{1}} here." })).body, { ok: true, status: "Pending", note: "It is at Meta already, so its text was not changed." });
  assert.deepEqual((await call("template", body)).body, { ok: true, status: "Pending" });
  assert.equal(world.submitted.length, 1);
  assert.equal((await Template.findOne())!.content.body, body.text);

  const wrong = await call("template", { ...body, name: "week_2", text: "{{1}} we miss you." });
  assert.equal(wrong.status, 422);
  assert.match(String(wrong.body.error), /blank at the very start/);
  assert.equal(await Template.countDocuments(), 1);
});

test("a draft takes the new text from n8n, also before WhatsApp is connected", async () => {
  await Template.create({ name: "week_1", language: "en", category: "MARKETING", status: "Draft", content: { ...emptyTemplate(), header: { kind: "video", text: "" }, body: "Old" } });
  deps.account = null;
  const res = await call("template", { name: "week_1", text: "New text", buttons: ["Yes"] });
  assert.deepEqual([res.status, res.body.status], [200, "Draft"]);
  assert.match(String(res.body.note), /WhatsApp is not connected yet/);
  const t = (await Template.findOne())!;
  assert.deepEqual([t.status, t.content.header.kind, t.content.body, await Template.countDocuments()], ["Draft", "none", "New text", 1]);
});

const workflow = (more = {}) => ({
  id: "wf1", name: "Marketing", active: true, isArchived: false,
  nodes: [
    { id: "a", name: "Every Tuesday", type: "n8n-nodes-base.scheduleTrigger", position: [0, 0], parameters: { secret: "hush" } },
    { id: "b", name: "Owner?", type: "n8n-nodes-base.if", position: [220, 0], parameters: {} },
    { id: "c", name: "Send", type: "n8n-nodes-base.httpRequest", position: [440, 100], parameters: { url: "https://hidden.example.com" }, onError: "continueErrorOutput", disabled: true },
    { id: "d", name: "Which?", type: "n8n-nodes-base.switch", position: [660, 0], parameters: { rules: { values: [{ outputKey: "Yes" }, { outputKey: "No" }] } } },
    { id: "m", name: "Model", type: "@n8n/n8n-nodes-langchain.lmChatOpenAi", position: [660, 300], parameters: {} },
    { id: "n", name: "Note", type: "n8n-nodes-base.stickyNote", position: [-50, -200], parameters: { content: "## 1. Tuesday", width: 900, height: 500, color: 4 } },
  ],
  connections: {
    "Every Tuesday": { main: [[{ node: "Owner?", type: "main", index: 0 }]] }, "Owner?": { main: [null, [{ node: "Send", type: "main", index: 0 }]] },
    Send: { main: [[{ node: "Which?", type: "main", index: 0 }, { node: "Gone", type: "main", index: 0 }]] }, Model: { ai_languageModel: [[{ node: "Which?", type: "ai_languageModel", index: 0 }]] },
  }, ...more,
});
const list = async (as = cookie) => (await api(as, "GET", "/api/n8n/workflows")).body as N8nList;
const full = async (id: string, as = cookie) => await api(as, "GET", `/api/n8n/workflows/${id}`) as { status: number; body: N8nFull };

test("a workflow from n8n's file is drawn, without what its boxes hold", async () => {
  assert.deepEqual(await list(), { site: null, connectionId: null, problem: null, items: [] });
  const { status, body } = await api(cookie, "POST", "/api/n8n/files", workflow({ active: false }));
  assert.deepEqual([status, body], [201, { id: "wf1" }]);
  const [row] = (await list()).items;
  assert.deepEqual({ ...row, fileAt: null }, { id: "wf1", name: "Marketing", active: false, boxes: 5, lastRun: null, url: null, fileAt: null });
  const { drawing, runs } = (await full("wf1")).body;
  assert.deepEqual(runs, []);
  assert.deepEqual(drawing.boxes.map((b) => [b.name, b.kind, b.x, b.y, b.off, b.outputs]), [
    ["Every Tuesday", "scheduleTrigger", 0, 0, false, [""]], ["Owner?", "if", 220, 0, false, ["True", "False"]], ["Send", "httpRequest", 440, 100, true, ["", "Error"]],
    ["Which?", "switch", 660, 0, false, ["Yes", "No"]], ["Model", "lmChatOpenAi", 660, 300, false, [""]],
  ]);
  assert.deepEqual(drawing.notes, [{ id: "n", text: "## 1. Tuesday", x: -50, y: -200, width: 900, height: 500, colour: 4 }]);
  assert.deepEqual(drawing.lines, [{ from: "a", output: 0, to: "b", part: false }, { from: "b", output: 1, to: "c", part: false }, { from: "c", output: 0, to: "d", part: false }, { from: "m", output: 0, to: "d", part: true }]);
  assert.ok(!JSON.stringify((await full("wf1")).body).match(/hush|hidden/));

  // The same workflow again takes the place of the old one.
  await api(cookie, "POST", "/api/n8n/files", workflow({ name: "Marketing 2" }));
  assert.deepEqual((await list()).items.map((w) => w.name), ["Marketing 2"]);
  assert.equal((await api(cookie, "DELETE", "/api/n8n/files/wf1")).status, 200);
  assert.equal((await full("wf1")).status, 404);
  for (const wrong of [{}, [], { bsmSet: 1, name: "x" }, { name: "x", nodes: "y", connections: {} }]) assert.equal((await api(cookie, "POST", "/api/n8n/files", wrong)).status, 400);
});

test("with n8n's key the workflows are live, with their last runs", async () => {
  await api(cookie, "POST", "/api/n8n/files", workflow({ name: "Old copy" }));
  const runs = [
    { id: "12", workflowId: "wf1", status: "running", startedAt: "2026-12-29T06:00:00.000Z" }, { id: "11", workflowId: "wf1", status: "error", startedAt: "2026-12-22T06:00:00.000Z" },
    { id: "10", workflowId: "wf2", status: "success", startedAt: "2026-12-20T06:00:00.000Z" },
  ];
  world.answer = () => {
    const { pathname, searchParams } = new URL(world.calls.at(-1)!.url);
    const of = searchParams.get("workflowId");
    const data = pathname === "/api/v1/workflows" ? { data: [workflow(), workflow({ id: "wf2", name: "Another", active: false }), workflow({ id: "wf3", isArchived: true })] }
      : pathname === "/api/v1/workflows/wf1" ? workflow() : pathname === "/api/v1/executions" ? { data: runs.filter((r) => !of || r.workflowId === of) } : null;
    return { status: data ? 200 : 404, text: JSON.stringify(data ?? {}) };
  };
  const made = await api(cookie, "POST", "/api/connections", { kind: "key", name: "n8n", site: `${N8N}/home`, place: "header", field: "X-N8N-API-KEY", key: "n8n-key-123456", testUrl: `${N8N}/api/v1/workflows?limit=1` });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const { site, items, problem, connectionId } = await list();
  assert.deepEqual([site, problem, connectionId], [N8N, null, (made.body as { id: string }).id]);
  assert.deepEqual(items.map((w) => [w.id, w.name, w.active, w.lastRun, w.url, w.fileAt]), [
    ["wf1", "Marketing", true, { id: "12", at: runs[0]!.startedAt, ok: null }, `${N8N}/workflow/wf1`, null], ["wf2", "Another", false, { id: "10", at: runs[2]!.startedAt, ok: true }, `${N8N}/workflow/wf2`, null],
  ]);
  assert.ok(world.calls.every((c) => c.headers["X-N8N-API-KEY"] === "n8n-key-123456"));
  const one = (await full("wf1")).body;
  assert.deepEqual([one.drawing.boxes.length, one.runs.map((r) => r.ok), one.url], [5, [null, false], `${N8N}/workflow/wf1`]);
  assert.equal((await full("wf9")).status, 404);

  // n8n is down: what came from files is still there, with the reason.
  world.answer = () => ({ status: 401, text: "" });
  const down = await list();
  assert.match(down.problem!, /refused the key/);
  assert.deepEqual(down.items.map((w) => [w.name, w.url]), [["Old copy", `${N8N}/workflow/wf1`]]);
  assert.equal(((await api(cookie, "GET", "/api/connections")).body as ConnectionList).items[0]!.state, "failed");
});

test("each role sees only its part", async () => {
  await approved();
  await send({ template: "week_1", values: ["Ravi"] });
  const { cookie: sales } = await login("Sales");
  for (const [method, path] of [["GET", "/api/n8n"], ["GET", "/api/n8n/workflows"]] as const) assert.equal((await api(sales, method, path)).status, 403);
  await RoleAccess.create({ _id: "Sales", access: { ...DEFAULT_ACCESS.Sales, workflows: "see" } });
  assert.deepEqual(await home(sales), { connected: true, link: null, messages: null });
  assert.equal((await api(sales, "GET", "/api/n8n/workflows")).status, 200);
  for (const [method, path, body] of [["PUT", "/api/n8n/link", { answers: "" }], ["POST", "/api/n8n/link/key"], ["POST", "/api/n8n/link/test"], ["DELETE", "/api/n8n/link"], ["POST", "/api/n8n/files", workflow()], ["DELETE", "/api/n8n/files/wf1"]] as const)
    assert.equal((await api(sales, method, path, body)).status, 403, `${method} ${path}`);
  // It is no trigger, so nobody deletes it there by mistake.
  assert.deepEqual((await api(cookie, "GET", "/api/settings/hooks")).body as HookRow[], []);
  const { _id } = (await Hook.findOne())!;
  assert.equal((await api(cookie, "PUT", `/api/settings/hooks/${_id}`, { name: "x", url: "https://evil.example.com/x", events: ["contact.added"] })).status, 404);
  await api(cookie, "DELETE", `/api/settings/hooks/${_id}`);
  assert.equal(await Hook.countDocuments(), 1);
  assert.equal(await Message.countDocuments({ n8n: true }), 1);
});
