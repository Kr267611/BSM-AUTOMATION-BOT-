import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import type { Server } from "node:http";
import bcrypt from "bcryptjs";
import { validateFlow, type Flow } from "../../shared/flow.ts";
import { createApp } from "../src/app.ts";
import { readEnv } from "../src/env.ts";
import { Alert, Bot, Contact, Message, Session, User, WebhookLog, type Role } from "../src/models.ts";
import { seed } from "../src/seed.ts";
import { useDatabase } from "./db.ts";
import { box, flow, start } from "./helpers.ts";

useDatabase();

const env = readEnv({
  MONGO_URI: "x", JWT_SECRET: "s".repeat(40), META_APP_SECRET: "app-secret", META_VERIFY_TOKEN: "verify-me", META_PHONE_NUMBER_ID: "111",
  COMBOT_WEBHOOK_SECRET: "c".repeat(30), ADMIN_EMAIL: "Boss@example.com", ADMIN_PASSWORD: "first-password",
});
const sent: string[] = [];
let server: Server;
let base = "";
before(async () => {
  const deps = { now: () => new Date(), phoneNumberId: "111", sender: { ready: true, send: async (_: unknown, o: { text: string }) => { sent.push(o.text); return { id: `o${Math.random()}` }; } } };
  const sheets = { email: "robot@example.com", client: { headers: async () => ["Date", "Phone"], append: async () => {} } };
  server = createApp({ env, deps, sheets }).listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { sent.length = 0; });

async function api(cookie: string, method: string, path: string, body?: unknown) {
  const res = await fetch(base + path, { method, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text, cookie: res.headers.getSetCookie()[0]?.split(";")[0] ?? "" };
}
const hash = bcrypt.hashSync("password-123", 4);
async function login(role: Role, email = `${role.toLowerCase()}@example.com`) {
  const user = await User.create({ name: role, email, role, passwordHash: hash });
  const res = await api("", "POST", "/api/login", { email, password: "password-123" });
  assert.equal(res.status, 200);
  return { cookie: res.cookie, id: String(user._id) };
}
const good = (word = "hi"): Flow => flow([start(word), box("m", "message", { text: "Hello" })], "start/row:r1>m");
const bad = () => flow([start("hi"), box("m", "message", { text: "" })], "start/row:r1>m");

test("login: wrong password, wrong email and no cookie are refused", async () => {
  const { cookie } = await login("Admin");
  assert.equal((await api("", "GET", "/api/me")).status, 401);
  assert.equal((await api("", "GET", "/api/bots")).status, 401);
  assert.equal((await api("", "POST", "/api/login", { email: "admin@example.com", password: "nope" })).status, 401);
  assert.equal((await api("", "POST", "/api/login", { email: "x@example.com", password: "nope" })).status, 401);
  assert.equal((await api("", "POST", "/api/login", { email: { $ne: null }, password: "nope" })).status, 400);
  const me = await api(cookie, "GET", "/api/me");
  assert.deepEqual([me.body.role, me.body.email, me.body.passwordHash], ["Admin", "admin@example.com", undefined]);
  assert.equal((await api(cookie, "GET", "/api/nothing")).status, 404);
});

test("a switched-off person and an old password lose their login", async () => {
  const mis = await login("MIS");
  assert.equal((await api(mis.cookie, "PUT", "/api/me/password", { current: "wrong", next: "new-password-1" })).status, 400);
  const changed = await api(mis.cookie, "PUT", "/api/me/password", { current: "password-123", next: "new-password-1" });
  assert.equal(changed.status, 200);
  assert.equal((await api(mis.cookie, "GET", "/api/me")).status, 401);
  assert.equal((await api(changed.cookie, "GET", "/api/me")).status, 200);
  await User.updateOne({ _id: mis.id }, { active: false });
  assert.equal((await api(changed.cookie, "GET", "/api/me")).status, 401);
});

test("bots: create, save, switch on, copy, delete", async () => {
  const { cookie } = await login("MIS");
  const made = await api(cookie, "POST", "/api/bots", { name: "Greeting" });
  assert.equal(made.status, 201);
  const url = `/api/bots/${made.body.id}`;
  assert.equal(made.body.flow.boxes[0].type, "start");

  const saved = await api(cookie, "PUT", url, { name: "Greeting 2", flow: good(), version: made.body.version });
  assert.deepEqual([saved.status, saved.body.name, saved.body.version], [200, "Greeting 2", 2]);
  // Someone else had the old version open.
  assert.equal((await api(cookie, "PUT", url, { name: "Mine", flow: good(), version: 1 })).status, 409);

  assert.equal((await api(cookie, "POST", `${url}/active`, { active: true })).body.active, true);
  const refused = await api(cookie, "PUT", url, { name: "Greeting", flow: bad(), version: 2 });
  assert.equal(refused.status, 422);
  assert.match(refused.body.problems[0].text, /Write the message/);
  assert.equal((await Bot.findById(made.body.id))!.name, "Greeting 2");

  const copy = await api(cookie, "POST", `${url}/copy`);
  assert.deepEqual([copy.body.name, copy.body.active], ["Greeting 2 (copy)", false]);
  const list = await api(cookie, "GET", "/api/bots");
  assert.deepEqual(list.body.map((b: { name: string }) => b.name).sort(), ["Greeting 2", "Greeting 2 (copy)"]);
  assert.deepEqual(list.body[0].starts, [["hi"]]);
  assert.deepEqual(list.body[0].uses, ["message"]);
  assert.equal((await api(cookie, "DELETE", url)).status, 204);
  assert.equal((await api(cookie, "GET", url)).status, 404);
  assert.equal((await api(cookie, "GET", "/api/bots/not-an-id")).status, 404);
});

test("a bot with errors can be saved while off, but not switched on", async () => {
  const { cookie } = await login("Admin");
  const { body } = await api(cookie, "POST", "/api/bots", { name: "Draft" });
  assert.equal((await api(cookie, "PUT", `/api/bots/${body.id}`, { name: "Draft", flow: bad(), version: 1 })).status, 200);
  const on = await api(cookie, "POST", `/api/bots/${body.id}/active`, { active: true });
  assert.equal(on.status, 422);
  assert.equal(on.body.problems.length, 1);
});

test("two live bots cannot share exact words, or both take the first message of the day", async () => {
  const { cookie } = await login("Admin");
  const day = () => flow([box("start", "start", { match: "firstOfDay" }), box("m", "message", { text: "x" })], "start>m");
  await Bot.create({ name: "One", active: true, flow: good("Call owner") });
  await Bot.create({ name: "Day", active: true, flow: day() });
  const two = await Bot.create({ name: "Two", flow: good("call OWNER!") });
  const res = await api(cookie, "POST", `/api/bots/${two._id}/active`, { active: true });
  assert.equal(res.status, 409);
  assert.match(res.body.error, /"call OWNER!".*"One"/);
  const day2 = await Bot.create({ name: "Day 2", flow: day() });
  assert.equal((await api(cookie, "POST", `/api/bots/${day2._id}/active`, { active: true })).status, 409);
  await Bot.updateOne({ name: "Two" }, { active: true, flow: good("other") });
  assert.equal((await api(cookie, "PUT", `/api/bots/${two._id}`, { name: "Two", flow: good("Call owner"), version: 1 })).status, 409);
});

test("switching a bot off ends its open questions", async () => {
  const { cookie } = await login("Admin");
  const b = await Bot.create({ name: "One", active: true, flow: good() });
  await Session.create({ contactId: b._id, botId: b._id, state: { boxId: "q", tries: 0, vars: {}, waitMinutes: null }, until: new Date() });
  await api(cookie, "POST", `/api/bots/${b._id}/active`, { active: false });
  assert.equal(await Session.countDocuments(), 0);
});

test("a malformed drawing is refused", async () => {
  const { cookie } = await login("Admin");
  const { body } = await api(cookie, "POST", "/api/bots", { name: "X" });
  for (const f of [{ boxes: "x", lines: [] }, { boxes: [{ id: "a", type: "rocket", data: {} }], lines: [] }, {}]) {
    assert.equal((await api(cookie, "PUT", `/api/bots/${body.id}`, { name: "X", flow: f, version: 1 })).status, 400);
  }
});

test("the test phone works on an unsaved drawing", async () => {
  const { cookie } = await login("MIS");
  const res = await api(cookie, "POST", "/api/bots/test", { flow: good(), state: null, contact: { name: "T" }, input: { kind: "text", text: "Hi" }, firstOfDay: true });
  assert.deepEqual(res.body.events[0], { kind: "bot", text: "Hello" });
  assert.equal(sent.length, 0);
});

test("Sales and CRM: no bots, no team, no settings, and only the chats given to them", async () => {
  const sales = await login("Sales");
  for (const [method, path] of [["GET", "/api/bots"], ["POST", "/api/bots"], ["GET", "/api/team"], ["GET", "/api/settings"], ["GET", "/api/settings/webhooks"]] as const) {
    assert.equal((await api(sales.cookie, method, path, method === "POST" ? { name: "x" } : undefined)).status, 403, path);
  }
  const mine = await Contact.create({ phone: "919800000001", name: "Mine", assignedTo: sales.id, handoverUntil: new Date(Date.now() + 1e6), lastMessageAt: new Date() });
  const other = await Contact.create({ phone: "919800000002", name: "Other", lastMessageAt: new Date() });
  await Message.create({ contactId: mine._id, direction: "in", kind: "text", text: "hello", status: "received", at: new Date() });
  const names = (r: { body: { items: { name: string }[] } }) => r.body.items.map((c) => c.name);
  assert.deepEqual(names(await api(sales.cookie, "GET", "/api/chats")), ["Mine"]);
  assert.deepEqual(names(await api(sales.cookie, "GET", "/api/contacts")), ["Mine"]);
  assert.equal((await api(sales.cookie, "GET", `/api/chats/${mine._id}`)).body.messages[0].text, "hello");
  assert.equal((await api(sales.cookie, "GET", `/api/chats/${other._id}`)).status, 404);
  assert.equal((await api(sales.cookie, "POST", `/api/chats/${other._id}/done`)).status, 404);
  assert.equal((await api(sales.cookie, "POST", `/api/chats/${mine._id}/done`)).status, 200);
  assert.equal((await Contact.findById(mine._id))!.handoverUntil, null);
  const admin = await login("Admin");
  assert.equal(names(await api(admin.cookie, "GET", "/api/contacts")).length, 2);
  assert.deepEqual(names(await api(admin.cookie, "GET", "/api/contacts?q=000002")), ["Other"]);
  assert.deepEqual(names(await api(admin.cookie, "GET", "/api/contacts?q=(")), []);
});

test("only Admin and MIS can lift an opt-out", async () => {
  const [sales, mis] = [await login("Sales"), await login("MIS")];
  const c = await Contact.create({ phone: "919800000001", optedOut: true, engagement: "Stop", assignedTo: sales.id });
  assert.equal((await api(sales.cookie, "PATCH", `/api/contacts/${c._id}`, { optedOut: false })).status, 403);
  assert.equal((await api(mis.cookie, "PATCH", `/api/contacts/${c._id}`, { optedOut: false })).status, 200);
  const after = (await Contact.findById(c._id))!;
  assert.deepEqual([after.optedOut, after.engagement], [false, null]);
});

test("team: only Admin, and never without an Admin", async () => {
  const [admin, mis] = [await login("Admin"), await login("MIS")];
  assert.equal((await api(mis.cookie, "GET", "/api/team")).status, 403);
  assert.equal((await api(mis.cookie, "GET", "/api/team/names")).body.length, 2);
  const person = { name: "New", email: "New@Example.com", role: "Sales", phone: "98000 00005", password: "long-enough-1" };
  const made = await api(admin.cookie, "POST", "/api/team", person);
  assert.deepEqual([made.status, made.body.email, made.body.phone], [201, "new@example.com", "919800000005"]);
  assert.equal((await api(admin.cookie, "POST", "/api/team", person)).status, 409);
  assert.equal((await api(admin.cookie, "POST", "/api/team", { ...person, email: "b@example.com", password: "short" })).status, 400);
  assert.equal((await api(admin.cookie, "PATCH", `/api/team/${admin.id}`, { active: false })).status, 409);
  assert.equal((await api(admin.cookie, "PATCH", `/api/team/${admin.id}`, { role: "MIS" })).status, 409);
  assert.equal((await api(admin.cookie, "PATCH", `/api/team/${made.body.id}`, { role: "Admin" })).status, 200);
  assert.equal((await api(admin.cookie, "PATCH", `/api/team/${admin.id}`, { role: "MIS" })).status, 200);
});

test("home shows counts, button taps and my alerts", async () => {
  const admin = await login("Admin");
  const c = await Contact.create({ phone: "919800000001", name: "Ravi" });
  const at = new Date();
  for (let i = 0; i < 2; i++) await Message.create({ contactId: c._id, direction: "in", kind: "button", text: "Call owner", status: "received", at });
  await Message.create({ contactId: c._id, direction: "out", kind: "text", text: "x", status: "failed", error: "No", at });
  await Message.create({ contactId: c._id, direction: "in", kind: "button", text: "Old button", status: "received", at });
  await Bot.create({ name: "Replies", flow: flow([start("Visit", "call OWNER ")]), updatedBy: admin.id });
  const alert = await Alert.create({ userId: admin.id, contactId: c._id, text: "Ravi wants a call" });
  const home = (await api(admin.cookie, "GET", "/api/home")).body;
  assert.deepEqual(home.today, { received: 3, sent: 0, failed: 1 });
  assert.deepEqual(home.taps, [{ text: "Call owner", count: 2, people: 1, row: 1 }, { text: "Old button", count: 1, people: 1, row: null }]);
  assert.equal(home.alerts[0].text, "Ravi wants a call");
  assert.equal((await api(admin.cookie, "POST", `/api/home/alerts/${alert._id}/seen`)).status, 200);
  assert.equal((await api(admin.cookie, "GET", "/api/home")).body.alerts.length, 0);
});

test("settings: connection state without secrets, and a sheet's headings", async () => {
  const { cookie } = await login("Admin");
  const s = await api(cookie, "GET", "/api/settings");
  assert.equal(s.status, 200);
  assert.ok(!JSON.stringify(s.body).includes("app-secret"));
  assert.equal(s.body.google.email, "robot@example.com");
  assert.deepEqual((await api(cookie, "POST", "/api/settings/sheets/check", { link: "x".repeat(30), tab: "Taps" })).body, { headers: ["Date", "Phone"] });
  assert.equal((await api(cookie, "POST", "/api/settings/sheets/check", { link: "nonsense", tab: "Taps" })).status, 400);
});

const tapCall = () => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "111" }, contacts: [{ wa_id: "919800000001", profile: { name: "Ravi" } }], messages: [{ from: "919800000001", id: "w1", timestamp: String(Math.floor(Date.now() / 1000)), type: "button", button: { text: "hi", payload: "hi" } }] } }] }] });
const until = async (ok: () => boolean | Promise<boolean>) => { for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 20)); };

test("Meta's webhook: challenge, signature, and a tap that gets its reply", async () => {
  assert.equal((await api("", "GET", "/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345")).body, "12345");
  assert.equal((await api("", "GET", "/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345")).status, 403);
  await Bot.create({ name: "Hi", active: true, flow: good() });
  const body = JSON.stringify(tapCall());
  const post = (signature: string) => fetch(`${base}/webhooks/meta`, { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": signature } });
  assert.equal((await post("sha256=bad")).status, 401);
  assert.equal(await WebhookLog.countDocuments(), 0);
  assert.equal((await post("sha256=" + createHmac("sha256", "app-secret").update(body).digest("hex"))).status, 200);
  await until(() => sent.length > 0);
  assert.deepEqual(sent, ["Hello"]);
  await until(async () => !!(await WebhookLog.findOne({ status: "done" })));
});

test("com.bot's webhook: only with the secret, any format is kept", async () => {
  const url = `/webhooks/combot/${"c".repeat(30)}`;
  assert.equal((await api("", "POST", "/webhooks/combot/wrong", {})).status, 404);
  assert.equal((await api("", "GET", url)).status, 200);
  assert.equal((await api("", "POST", url, { event: "incoming", mobile: "x" })).status, 200);
  await fetch(base + url, { method: "POST", body: new URLSearchParams({ mobile: "x", text: "hi" }) });
  await until(async () => (await WebhookLog.countDocuments({ status: "notUnderstood" })) === 2);
  assert.deepEqual((await WebhookLog.find().sort({ at: 1 })).map((l) => l.raw), [{ event: "incoming", mobile: "x" }, { mobile: "x", text: "hi" }]);
});

test("first start makes one Admin and the Rediscover bot, switched off, and does not bring it back", async () => {
  await seed(env);
  await seed(env);
  assert.equal(await User.countDocuments(), 1);
  assert.equal((await api("", "POST", "/api/login", { email: "boss@example.com", password: "first-password" })).status, 200);
  const bots = await Bot.find();
  assert.equal(bots.length, 1);
  assert.equal(bots[0]!.active, false);
  const words = bots[0]!.flow.boxes.flatMap((b) => (b.type === "start" ? b.data.rows.flatMap((r) => r.words) : []));
  assert.deepEqual(words, ["Visit our mill", "Call sales agent", "Call owner", "Call CRM", "Not interested"]);
  // Everything it still needs is a blank to fill in; the drawing itself is sound.
  assert.ok(validateFlow(bots[0]!.flow).every((p) => /^(Fill in \[\[|Paste the Google Sheet link)/.test(p.text)), JSON.stringify(validateFlow(bots[0]!.flow)));
  await Bot.deleteMany({});
  await seed(env);
  assert.equal(await Bot.countDocuments(), 0);
});

test("an alert links to its chat only for people who may open that chat", async () => {
  const sales = await login("Sales");
  const mine = await Contact.create({ phone: "919800000001", name: "Mine", assignedTo: sales.id });
  const other = await Contact.create({ phone: "919800000002", name: "Other" });
  await Alert.create({ userId: sales.id, contactId: mine._id, text: "a", at: new Date(1) }, { userId: sales.id, contactId: other._id, text: "b", at: new Date(2) });
  const { alerts } = (await api(sales.cookie, "GET", "/api/home")).body;
  assert.deepEqual(alerts.map((a: { contactName: string; contactId: string | null }) => [a.contactName, a.contactId]), [["Other", null], ["Mine", String(mine._id)]]);
});

test("a secret made by the host still works inside the com.bot address, and Connections shows the verify token", async () => {
  const made = readEnv({ MONGO_URI: "x", JWT_SECRET: "s".repeat(40), COMBOT_WEBHOOK_SECRET: "ab/cd+ef0123456789012345678901234567890123=" });
  assert.equal(made.COMBOT_WEBHOOK_SECRET, "abcdef0123456789012345678901234567890123");
  assert.throws(() => readEnv({ MONGO_URI: "x", JWT_SECRET: "s".repeat(40), COMBOT_WEBHOOK_SECRET: "too/short/after////////////cleaning" }), /at least 24/);
  const { cookie } = await login("Admin");
  assert.equal((await api(cookie, "GET", "/api/settings")).body.meta.verifyToken, "verify-me");
});

test("the app has its own database, also when the MongoDB link names another", () => {
  assert.equal(readEnv({ MONGO_URI: "mongodb://host/other_app", JWT_SECRET: "s".repeat(40) }).MONGO_DB, "bsm_automation_bot");
});
