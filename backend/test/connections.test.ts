/** Accounts in other programs: what is saved, who may see it, and where a key may go. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test } from "node:test";
import { DEFAULT_ACCESS, type Access } from "../../shared/access.ts";
import type { Home, RunPage, RunStep, Settings, WorkflowFull } from "../../shared/api.ts";
import { siteOf, type ConnectionList, type ConnectionName, type FoundNumber } from "../../shared/connection.ts";
import { validateFlow, type BoxData } from "../../shared/flow.ts";
import { emptyTemplate } from "../../shared/template.ts";
import { Campaign, Connection, Contact, RoleAccess, Template } from "../src/models.ts";
import { testAccounts, useConnections } from "../src/services/connections.ts";
import { lockWith } from "../src/services/lock.ts";
import { runWorkflows } from "../src/services/workflowRuns.ts";
import { env, useApp } from "./app.ts";
import { box, flow } from "./helpers.ts";

const app = useApp();
const { api, login, world, deps } = app;
const KEY = "sk-test-12345678";
const atStart = { ...deps, callOut: deps.callOut };
const usual = world.answer;
let cookie = "";
beforeEach(async () => {
  Object.assign(deps, { google: undefined }, atStart);
  world.answer = usual;
  ({ cookie } = await login("Admin"));
});

const keyed = (over = {}) => ({ kind: "key", name: "Prices", site: "https://api.example.com/v1", place: "bearer", field: "", key: KEY, testUrl: "", anyway: false, ...over });
const add = (body: object) => api(cookie, "POST", "/api/connections", body);
const added = async (body: object) => { const res = await add(body); assert.equal(res.status, 201, JSON.stringify(res.body)); return (res.body as { id: string }).id; };
const list = async (as = cookie) => (await api(as, "GET", "/api/connections")).body as ConnectionList;
const calling = (connectionId: string, url = "https://api.example.com/price", data: Partial<BoxData["call"]> = {}) =>
  flow([box("start", "trigger", { fields: [{ id: "f", name: "path", example: "" }] }), box("ask", "call", { url, connectionId, ...data })], "start>ask");
const tryOut = async (f: ReturnType<typeof flow>, data = {}) => (await api(cookie, "POST", "/api/workflows/test", { flow: f, data })).body as { steps: RunStep[]; error: string | null };
async function live(f: ReturnType<typeof flow>) {
  const made = (await api(cookie, "POST", "/api/workflows", { name: "Ask" })).body as WorkflowFull;
  assert.equal((await api(cookie, "PUT", `/api/workflows/${made.id}`, { name: "Ask", flow: f, version: made.version })).status, 200);
  return { id: made.id, path: new URL(made.address!).pathname, on: (active = true) => api(cookie, "POST", `/api/workflows/${made.id}/active`, { active }) };
}
const access = (role: "Sales" | "CRM", change: Partial<Access>) => RoleAccess.create({ _id: role, access: { ...DEFAULT_ACCESS[role], ...change } });

test("a lock opens only with the same secret and for the same site", () => {
  const lock = lockWith("a".repeat(30))!;
  const locked = lock.close({ key: KEY }, "key https://a.example.com");
  assert.deepEqual(lock.open(locked, "key https://a.example.com"), { key: KEY });
  assert.notEqual(lock.close({ key: KEY }, "key https://a.example.com"), locked);
  assert.ok(!Buffer.from(locked, "base64").toString("latin1").includes(KEY));
  assert.throws(() => lock.open(locked, "key https://b.example.com"), /Enter the key again/);
  assert.throws(() => lockWith("b".repeat(30))!.open(locked, "key https://a.example.com"), /Enter the key again/);
  assert.equal(lockWith(""), null);
});

test("the site of an address", () => {
  assert.equal(siteOf(" https://API.example.com/v1?x=1 "), "https://api.example.com");
  assert.equal(siteOf("https://api.example.com/{{path}}"), "https://api.example.com");
  assert.equal(siteOf("https://api.example.com:8443"), "https://api.example.com:8443");
  assert.equal(siteOf("https://api.example.com@evil.example.org/"), "https://evil.example.org");
  for (const bad of ["http://api.example.com", "https://{{site}}/x", "api.example.com", ""]) assert.equal(siteOf(bad), null);
});

test("a key is tested, locked away, and never shown again", async () => {
  const id = await added(keyed({ testUrl: "https://api.example.com/me" }));
  assert.deepEqual(world.calls.map((c) => [c.method, c.url, c.headers]), [["GET", "https://api.example.com/me", { Authorization: `Bearer ${KEY}` }]]);
  const { items: [c], ready } = await list();
  assert.equal(ready, true);
  assert.deepEqual([c!.id, c!.name, c!.state, c!.details.site], [id, "Prices", "working", "https://api.example.com"]);
  const seen = JSON.stringify([await list(), (await api(cookie, "GET", "/api/workflows/connections")).body, (await api(cookie, "POST", `/api/connections/${id}/test`)).body, (await api(cookie, "GET", "/api/activity")).body, await Connection.find().lean()]);
  assert.ok(!seen.includes(KEY));
  assert.ok(!JSON.stringify(await list()).includes("locked"));
});

test("a key that is refused is not saved, unless the person wants it", async () => {
  world.answer = () => ({ status: 401, text: `bad key ${KEY}` });
  const body = keyed({ testUrl: "https://api.example.com/me" });
  const no = await add(body);
  assert.equal(no.status, 409);
  assert.match(JSON.stringify(no.body), /It refused the key \(error 401\)/);
  assert.equal((await list()).items.length, 0);
  const id = await added({ ...body, anyway: true });
  assert.equal((await list()).items[0]!.state, "failed");
  world.answer = usual;
  const { items: [c] } = (await api(cookie, "POST", `/api/connections/${id}/test`)).body as ConnectionList;
  assert.deepEqual([c!.state, c!.error], ["working", null]);
});

test("what is typed wrongly is said at once", async () => {
  for (const [change, said] of [
    [{ site: "http://api.example.com" }, /https/], [{ site: "https://127.0.0.1" }, /public web address/], [{ site: "https://db.internal" }, /public web address/],
    [{ testUrl: "https://other.example.com/me" }, /must be on https:\/\/api\.example\.com/], [{ key: "" }, /Enter the key/], [{ place: "header", field: "a b" }, /header's name/], [{ place: "basic" }, /user name/], [{ name: " " }, /name/],
  ] as const) {
    const res = await add(keyed(change));
    assert.ok([400, 409].includes(res.status), JSON.stringify(change));
    assert.match(JSON.stringify(res.body), said);
  }
  assert.equal(world.calls.length, 0);
});

test("who may see connections, change them, and choose them", async () => {
  await added(keyed());
  const sales = (await login("Sales")).cookie;
  assert.equal((await api(sales, "GET", "/api/connections")).status, 403);
  assert.equal((await api(sales, "GET", "/api/workflows/connections")).status, 403);
  await access("Sales", { connections: "see" });
  await access("CRM", { workflows: "change" });
  assert.equal((await list(sales)).items.length, 1);
  assert.equal((await api(sales, "POST", "/api/connections", keyed())).status, 403);
  const { id } = (await list()).items[0]!;
  for (const [method, path, body] of [["PUT", id, keyed()], ["DELETE", id], ["POST", `${id}/test`]] as const) assert.equal((await api(sales, method, `/api/connections/${path}`, body)).status, 403);
  const crm = (await login("CRM")).cookie;
  assert.equal((await api(crm, "GET", "/api/connections")).status, 403);
  assert.deepEqual((await api(crm, "GET", "/api/workflows/connections")).body as ConnectionName[], [{ id, name: "Prices", site: "https://api.example.com" }]);
});

test("another site needs the key again, and the same site keeps it", async () => {
  const id = await added(keyed());
  const put = (change: object) => api(cookie, "PUT", `/api/connections/${id}`, keyed({ key: "", ...change }));
  const moved = await put({ site: "https://evil.example.org", testUrl: "https://evil.example.org/" });
  assert.equal(moved.status, 400);
  assert.match(JSON.stringify(moved.body), /enter the key again/);
  assert.equal(world.calls.length, 0);
  assert.equal((await put({ name: "New name", testUrl: "https://api.example.com/me" })).status, 200);
  assert.equal(world.calls[0]!.headers.Authorization, `Bearer ${KEY}`);
  assert.equal((await list()).items[0]!.name, "New name");
  assert.equal((await put({ site: "https://new.example.com", key: "another-key" })).status, 200);
  await tryOut(calling(id, "https://new.example.com/x"));
  assert.equal(world.calls.at(-1)!.headers.Authorization, "Bearer another-key");
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, { kind: "google", name: "x", json: "{}" })).status, 400);
});

test("every way to give a key, and none of them shows up in what comes back", async () => {
  world.answer = () => { const c = world.calls.at(-1)!; return { status: 200, text: JSON.stringify({ url: c.url, headers: c.headers }) }; };
  const cases = [
    [{ place: "header", field: "X-Api-Key" }, (c: typeof world.calls[0]) => c.headers["X-Api-Key"], KEY],
    [{ place: "basic", field: "mill" }, (c: typeof world.calls[0]) => c.headers.Authorization, `Basic ${Buffer.from(`mill:${KEY}`).toString("base64")}`],
    [{ place: "query", field: "key", key: "a&b c/1234" }, (c: typeof world.calls[0]) => c.url, "https://api.example.com/price?of=red&key=a%26b%20c%2F1234"],
  ] as const;
  for (const [change, got, wanted] of cases) {
    const id = await added(keyed(change));
    const { steps, error } = await tryOut(calling(id, "https://api.example.com/price?of=red", { headers: [{ id: "h", name: "x-api-key", value: "typed by hand" }] }));
    assert.equal(error, null);
    assert.equal(got(world.calls.at(-1)!), wanted);
    const secret = wanted.split(/[ =]/).at(change.place === "query" ? -1 : change.place === "basic" ? 1 : 0)!;
    assert.ok(!JSON.stringify(steps).includes(secret), `${change.place}: ${JSON.stringify(steps)}`);
    if (change.place === "header") assert.equal(Object.keys(world.calls.at(-1)!.headers).length, 1);
  }
});

test("a key stays hidden however the answer writes it", async () => {
  const key = 'a/b"c+d/12345';
  const id = await added(keyed({ key }));
  // The last one is cut off after 200 letters, in the middle of the key.
  for (const [status, text] of [[200, JSON.stringify({ key })], [200, JSON.stringify({ key }).replaceAll("/", "\\/")], [200, `k=${encodeURIComponent(key)}`], [500, "x".repeat(192) + key]] as const) {
    world.answer = () => ({ status, text });
    const said = JSON.stringify(await tryOut(calling(id)));
    assert.match(said, /\*\*\*/);
    assert.ok(!/12345|a\\*\/b|a%2Fb/.test(said), said);
  }
});

test("a key goes to its own site only", async () => {
  const id = await added(keyed());
  for (const url of ["https://evil.example.org/", "https://api.example.com.evil.example.org/", "https://api.example.com{{path}}", "https://api.example.com@evil.example.org/", "https://api.example.com:8443/"]) {
    const { error, steps } = await tryOut(calling(id, url), { path: ".evil.example.org/" });
    assert.match(`${error} ${JSON.stringify(steps)}`, /only for https:\/\/api\.example\.com/, url);
  }
  assert.equal(world.calls.length, 0);
  const names = (await api(cookie, "GET", "/api/workflows/connections")).body as ConnectionName[];
  const errors = (f: ReturnType<typeof flow>) => validateFlow(f, [], names).filter((p) => p.level === "error").map((p) => p.text).join();
  assert.equal(errors(calling(id)), "");
  assert.match(errors(calling(id, "https://evil.example.org/")), /is only for/);
  assert.match(errors(calling("f".repeat(24))), /was deleted/);
  assert.equal((await (await live(calling(id, "https://evil.example.org/"))).on()).status, 422);
});

test("a workflow uses the key, and the state follows what happens", async () => {
  const id = await added(keyed());
  assert.equal((await list()).items[0]!.state, "untested");
  const w = await live(calling(id));
  assert.equal((await w.on()).status, 200);
  const run = async () => { await api("", "POST", w.path, { path: "x" }); await runWorkflows(deps); };
  await run();
  assert.equal(world.calls[0]!.headers.Authorization, `Bearer ${KEY}`);
  let c = (await list()).items[0]!;
  assert.equal(c.state, "working");
  assert.deepEqual(c.usedBy, [{ id: w.id, name: "Ask", kind: "workflow", active: true }]);
  world.answer = () => ({ status: 403, text: "" });
  await run();
  c = (await list()).items[0]!;
  assert.deepEqual([c.state, c.error], ["failed", "It refused the key (error 403)"]);
  const runs = (await api(cookie, "GET", "/api/workflows/runs")).body as RunPage;
  assert.ok(!JSON.stringify(runs).includes(KEY));

  const no = await api(cookie, "DELETE", `/api/connections/${id}`);
  assert.equal(no.status, 409);
  assert.match(JSON.stringify(no.body), /Ask.* still needs this connection/);
  await w.on(false);
  assert.equal((await api(cookie, "DELETE", `/api/connections/${id}`)).status, 200);
  assert.equal((await w.on()).status, 422);
  assert.match((await tryOut(calling(id))).error!, /was deleted/);
});

test("without the server's lock nothing is saved, and with another one the keys must be entered again", async () => {
  deps.lock = null;
  assert.equal((await list()).ready, false);
  const no = await add(keyed());
  assert.equal(no.status, 409);
  assert.match(JSON.stringify(no.body), /CONNECTIONS_KEY/);
  deps.lock = atStart.lock;
  const id = await added(keyed({ testUrl: "https://api.example.com/me" }));
  deps.lock = lockWith("another".repeat(5));
  world.calls.length = 0;
  assert.match((await tryOut(calling(id))).error!, /Enter the key again/);
  const { items: [c] } = (await api(cookie, "POST", `/api/connections/${id}/test`)).body as ConnectionList;
  assert.equal(c!.state, "failed");
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, keyed({ key: "" }))).status, 409);
  assert.equal(world.calls.length, 0);
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, keyed())).status, 200);
  assert.equal((await tryOut(calling(id))).error, null);
});

/** Meta as the app sees it: two accounts, one good token, and one app whose messages go nowhere at first. */
type Subs = { object: string; callback_url: string; active: boolean; fields: { name: string }[] }[];
const newApp = () => ({ subs: [] as Subs, apps: [] as object[], targets: ["22222"] as string[] | undefined, scopes: ["whatsapp_business_management", "whatsapp_business_messaging"], ends: 0, noSwitch: false });
const meta = { ...newApp(), token: "good-token", calls: [] as { method: string; path: string; query: URLSearchParams; token: string; body: string }[], server: null as http.Server | null };
before(async () => {
  meta.server = http.createServer(async (req, res) => {
    const url = new URL(req.url!, "http://meta");
    let body = "";
    for await (const part of req) body += part;
    const token = (req.headers.authorization ?? "").replace("Bearer ", "");
    const path = url.pathname.replace(/^\/v[\d.]+\//, "");
    meta.calls.push({ method: req.method!, path, query: url.searchParams, token, body });
    const answer = (status: number, data: object) => { res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data)); };
    const no = (message: string, code = 100) => answer(400, { error: { message, code } });
    if (path === "debug_token" || path === "777/subscriptions") {
      if (token !== "777|real-secret") return no("Invalid OAuth access token signature.", 190);
      if (path === "debug_token") return answer(200, { data: { app_id: "777", is_valid: url.searchParams.get("input_token") === meta.token, expires_at: meta.ends, scopes: meta.scopes, granular_scopes: meta.scopes.map((scope) => ({ scope, ...(meta.targets ? { target_ids: meta.targets } : {}) })) } });
      if (req.method === "GET") return answer(200, { data: meta.subs });
      if (meta.noSwitch) return no("WhatsApp webhooks must be configured using the App Dashboard");
      const { object, callback_url, verify_token, fields } = JSON.parse(body) as { object: string; callback_url: string; verify_token: string; fields: string[] };
      const echo = await fetch(`${callback_url}?hub.mode=subscribe&hub.challenge=4321&hub.verify_token=${encodeURIComponent(verify_token)}`);
      if (!echo.ok || await echo.text() !== "4321") return no("Callback verification failed", 2200);
      meta.subs = [{ object, callback_url, active: true, fields: fields.map((name) => ({ name })) }];
      return answer(200, { success: true });
    }
    if (token !== meta.token) return no("Error validating access token", 190);
    if (path === "app") return answer(200, { id: "777", name: "Our app" });
    if (path.endsWith("/subscribed_apps")) {
      if (req.method === "POST") meta.apps.push({ whatsapp_business_api_data: { id: "777", name: "Our app" } });
      return answer(200, req.method === "POST" ? { success: true } : { data: meta.apps });
    }
    if (path === "22222/phone_numbers") return answer(200, { data: [{ id: "11111", display_phone_number: "+91 98000 00001", verified_name: "Test Mill" }] });
    if (path === "33333/phone_numbers") return answer(200, { data: [{ id: "11112", display_phone_number: "+91 98000 00002", verified_name: "Second Mill" }] });
    const proof = url.searchParams.get("appsecret_proof");
    if (proof && proof !== createHmac("sha256", "real-secret").update(token).digest("hex")) return no("Invalid appsecret_proof provided in the API argument");
    if (path === "22222/message_templates" || path === "33333/message_templates") return answer(200, { data: [{ id: "900", name: "from_meta", language: "en", status: "APPROVED", category: "UTILITY", components: [{ type: "BODY", text: "Hello" }] }] });
    if (path === "11111" || path === "11112") return answer(200, { display_phone_number: "+91 98000 00001", verified_name: "Test Mill", quality_rating: "GREEN", status: "CONNECTED" });
    if (path === "11111/messages") return answer(200, { messages: [{ id: "wamid.1" }] });
    return no("Unsupported get request. Object does not exist");
  }).listen(0);
  await new Promise((r) => meta.server!.once("listening", r));
  env.META_BASE_URL = `http://127.0.0.1:${(meta.server.address() as AddressInfo).port}`;
});
after(() => { meta.server!.closeAllConnections(); meta.server!.close(); });
beforeEach(() => { Object.assign(meta, newApp(), { token: "good-token" }); meta.calls.length = 0; deps.siteUrl = app.base; });
const whatsapp = (over = {}) => ({ kind: "whatsapp", name: "Mill number", phoneNumberId: "11111", businessId: "22222", token: "good-token", appSecret: "real-secret", ...over });
const signed = (secret: string) => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  return fetch(`${app.base}/webhooks/meta`, { method: "POST", headers: { "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }, body }).then((r) => r.status);
};

test("WhatsApp: says which value is wrong, and saves none of them", async () => {
  for (const [change, said] of [
    [{ token: "old-token" }, /access token.*Error validating/], [{ phoneNumberId: "99999" }, /phone number ID/], [{ businessId: "99999" }, /WhatsApp account ID/], [{ appSecret: "other-secret" }, /app secret/],
    [{ phoneNumberId: "+91 98000 00001" }, /only digits/], [{ token: "" }, /Enter the access token/],
  ] as const) {
    const res = await add(whatsapp(change));
    assert.ok([400, 409].includes(res.status));
    assert.match(JSON.stringify(res.body), said);
    assert.ok(!JSON.stringify(res.body).includes("real-secret"));
  }
  assert.equal(await Connection.countDocuments(), 0);
  assert.equal(deps.sender, atStart.sender);
});

test("WhatsApp: works at once, for sending, receiving and templates, and stops when it is deleted", async () => {
  const id = await added(whatsapp());
  const c = (await list()).items[0]!;
  assert.deepEqual([c.state, c.details.phone, c.details.business, c.details.receives], ["working", "+91 98000 00001", "Test Mill", "yes"]);
  assert.ok(!JSON.stringify(await list()).match(/good-token|real-secret/));
  assert.equal((await Template.findOne({ name: "from_meta" }))?.status, "Approved");

  const contact = await Contact.create({ phone: "919800000009", name: "Party", lastInboundAt: new Date() });
  assert.ok((await api(cookie, "POST", `/api/chats/${contact._id}/reply`, { text: "Hello" })).status < 300);
  const sent = meta.calls.findLast((call) => call.path.endsWith("/messages"))!;
  assert.deepEqual([sent.path, sent.token], ["11111/messages", "good-token"]);
  assert.equal(world.sent.length, 0);
  assert.equal(await signed("real-secret"), 200);
  assert.equal(await signed(env.META_APP_SECRET), 401);

  assert.match(JSON.stringify((await add(whatsapp())).body), /connected already/);
  // Empty fields keep the saved keys.
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, whatsapp({ name: "Renamed", token: "", appSecret: "" }))).status, 200);
  assert.equal(await signed("real-secret"), 200);

  assert.equal((await api(cookie, "DELETE", `/api/connections/${id}`)).status, 200);
  assert.equal(deps.sender.ready, false); // The test's settings name no token.
  assert.equal(await signed("real-secret"), 401);
  assert.equal(await signed(env.META_APP_SECRET), 200);
  const refused = await api(cookie, "POST", `/api/chats/${contact._id}/reply`, { text: "Hello" });
  assert.match(JSON.stringify(refused.body), /Open Automations, then Connections/);
});

const find = (over: object = {}, as = cookie) => api(as, "POST", "/api/connections/whatsapp/numbers", { token: "good-token", appSecret: "real-secret", ...over });

test("WhatsApp: the token and the app secret are enough to find the numbers", async () => {
  assert.deepEqual((await find()).body, [{ businessId: "22222", phoneNumberId: "11111", phone: "+91 98000 00001", name: "Test Mill" }]);
  meta.targets = ["22222", "33333", "44444"]; // The last one is not a WhatsApp account.
  assert.deepEqual(((await find()).body as FoundNumber[]).map((n) => n.phoneNumberId), ["11111", "11112"]);
  meta.targets = ["44444"];
  assert.match(JSON.stringify((await find()).body), /could not be read.*Object does not exist/);
  meta.targets = undefined; // A token for all accounts names none.
  assert.deepEqual((await find()).body, []);
  for (const [change, said] of [[{ token: "old-token" }, /Check the access token.*Error validating/], [{ appSecret: "0".repeat(16) + "abcdef0123456789" }, /"Check the app secret: it must come from the same app/], [{ appSecret: "other" }, /32 characters.*this has 5\./], [{ appSecret: "123456789012345" }, /This is the App ID/], [{ appSecret: "EAAother" }, /This is an access token/], [{ token: "" }, /Enter the access token/], [{ appSecret: "" }, /Enter the app secret/]] as const) {
    const res = await find(change);
    assert.ok([400, 409].includes(res.status));
    assert.match(JSON.stringify(res.body), said);
  }
  meta.scopes = ["whatsapp_business_management"];
  assert.match(JSON.stringify((await find()).body), /tick whatsapp_business_messaging/);
  assert.match(JSON.stringify((await add(whatsapp())).body), /tick whatsapp_business_messaging/);
  assert.equal(await Connection.countDocuments(), 0);
});

test("WhatsApp: the saved keys find the numbers again, but only for those who may change connections", async () => {
  const id = await added(whatsapp());
  assert.equal(((await find({ id, token: "", appSecret: "" })).body as FoundNumber[]).length, 1);
  await access("Sales", { connections: "see" });
  const sales = (await login("Sales")).cookie;
  assert.equal((await find({ id, token: "", appSecret: "" }, sales)).status, 403);
  assert.equal((await api(sales, "POST", `/api/connections/${id}/receive`)).status, 403);
});

const details = async () => (await list()).items[0]!.details;
const changed = () => meta.calls.filter((call) => call.method === "POST" && !call.path.endsWith("/messages"));

test("WhatsApp: messages come in without a step at Meta", async () => {
  meta.ends = Math.floor(Date.now() / 1000) + 3600;
  const id = await added(whatsapp());
  assert.deepEqual([(await details()).receives, (await details()).silent, (await details()).ends], ["yes", "", new Date(meta.ends * 1000).toISOString()]);
  assert.deepEqual(changed().map((call) => call.path), ["777/subscriptions", "22222/subscribed_apps"]);
  assert.deepEqual(JSON.parse(changed()[0]!.body), { object: "whatsapp_business_account", callback_url: `${app.base}/webhooks/meta`, verify_token: env.META_VERIFY_TOKEN, fields: ["messages"] });
  const system = async () => ((await api(cookie, "GET", "/api/home")).body as Home).system!;
  assert.deepEqual([(await system()).silent, (await system()).tokenEnds], [null, new Date(meta.ends * 1000).toISOString()]);

  // Switched off at Meta: noticed, and left off until someone wants it.
  meta.apps = []; meta.calls.length = 0; meta.ends = 0;
  await testAccounts(env, deps);
  assert.match((await system()).silent!, /switched off at Meta/);
  assert.equal((await system()).tokenEnds, null);
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, whatsapp({ name: "Renamed", token: "", appSecret: "" }))).status, 200);
  assert.deepEqual([changed().length, (await details()).receives], [0, ""]);
  assert.equal(((await api(cookie, "POST", `/api/connections/${id}/receive`)).body as ConnectionList).items[0]!.details.receives, "yes");
  meta.subs[0]!.active = false;
  await testAccounts(env, deps);
  assert.equal((await details()).receives, "");
});

test("WhatsApp: Meta's own app on a test number does not stand in the way", async () => {
  meta.apps = [{ whatsapp_business_api_data: { id: "999", name: "WA DevX Webhook Events 1P App" } }];
  await added(whatsapp());
  assert.equal((await details()).receives, "yes");
  assert.equal(meta.apps.length, 2);
});

test("WhatsApp: another app on the account is not joined without asking, and an app that serves another program is never taken over", async () => {
  meta.apps = [{ whatsapp_business_api_data: { id: "888", name: "Old provider" } }];
  const id = await added(whatsapp());
  assert.match((await details()).silent!, /Old provider already gets the messages/);
  assert.equal(changed().length, 0);
  await testAccounts(env, deps);
  assert.match((await details()).silent!, /Old provider already gets/);
  await api(cookie, "POST", `/api/connections/${id}/receive`);
  assert.equal((await details()).receives, "yes");
  assert.equal(meta.apps.length, 2);

  const elsewhere = "https://other.example.com/hook/secret-part";
  for (const change of [{ subs: [{ ...meta.subs[0]!, callback_url: elsewhere }] }, { subs: meta.subs, apps: [{ whatsapp_business_api_data: { id: "777" }, override_callback_uri: elsewhere }] }]) {
    Object.assign(meta, change); meta.calls.length = 0;
    await api(cookie, "POST", `/api/connections/${id}/receive`);
    assert.match((await details()).silent!, /sends its messages to other\.example\.com\. Use an app of its own/);
    assert.equal(changed().length, 0);
  }
});

test("WhatsApp: when receiving cannot be switched on, sending works and the reason is shown", async () => {
  meta.noSwitch = true;
  const id = await added(whatsapp());
  const c = (await list()).items[0]!;
  assert.equal(c.state, "working");
  assert.match(c.details.silent!, /must be configured using the App Dashboard/);
  const settings = (await api(cookie, "GET", "/api/settings")).body as Settings;
  assert.deepEqual([settings.meta.receives, settings.meta.connected], [false, true]);
  assert.match(settings.meta.silent!, /App Dashboard/);
  meta.noSwitch = false;
  await api(cookie, "POST", `/api/connections/${id}/receive`);
  assert.equal(((await api(cookie, "GET", "/api/settings")).body as Settings).meta.receives, true);

  await api(cookie, "DELETE", `/api/connections/${id}`);
  deps.siteUrl = "";
  await added(whatsapp());
  assert.match((await details()).silent!, /PUBLIC_URL/);
  assert.equal((await api(cookie, "PUT", `/api/connections/${(await list()).items[0]!.id}`, whatsapp({ token: "", appSecret: "" }))).status, 200);
  await api(cookie, "DELETE", `/api/connections/${(await list()).items[0]!.id}`);
  await added(whatsapp({ appSecret: "" }));
  assert.match((await details()).silent!, /Add the app secret/);
});

test("WhatsApp: another number stops running campaigns and forgets the files of the old one", async () => {
  const id = await added(whatsapp());
  const templateId = (await Template.create({ name: "t", language: "en", category: "UTILITY", status: "Approved", content: emptyTemplate() }))._id;
  const campaign = await Campaign.create({ name: "Diwali", templateId, templateName: "t", status: "Running", waFileId: "media1", audience: {}, createdBy: templateId });
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, whatsapp({ token: "", appSecret: "" }))).status, 200);
  assert.equal((await Campaign.findById(campaign._id))!.status, "Running");
  assert.equal((await api(cookie, "PUT", `/api/connections/${id}`, whatsapp({ phoneNumberId: "11112", token: "", appSecret: "" }))).status, 200);
  const now = (await Campaign.findById(campaign._id))!;
  assert.deepEqual([now.status, now.waFileId], ["Paused", null]);
  assert.match(now.problem!, /number was changed/);
});

test("WhatsApp: another account brings its own templates", async () => {
  const id = await added(whatsapp());
  await Template.deleteMany();
  const put = (change: object) => api(cookie, "PUT", `/api/connections/${id}`, whatsapp({ token: "", appSecret: "", ...change }));
  assert.equal((await put({ name: "Renamed" })).status, 200);
  assert.equal(await Template.countDocuments(), 0);
  assert.equal((await put({ businessId: "33333" })).status, 200);
  assert.equal(await Template.countDocuments(), 1);
});

test("a key that ends by itself is noticed, and the Dashboard says so", async () => {
  await added(whatsapp());
  const broken = async (as = cookie) => ((await api(as, "GET", "/api/home")).body as Home).system?.broken;
  await testAccounts(env, deps);
  assert.deepEqual(await broken(), []);
  meta.token = "a-newer-token";
  await testAccounts(env, deps);
  meta.token = "good-token";
  assert.match(JSON.stringify(await broken()), /Mill number.*access token/);
  assert.equal(await broken((await login("Sales")).cookie), undefined);
  await testAccounts(env, deps);
  assert.deepEqual(await broken(), []);
});

test("after a restart the saved accounts work, and a lost lock does not bring back the server's own", async () => {
  await added(whatsapp());
  const settings = { ...env, META_ACCESS_TOKEN: "good-token", META_PHONE_NUMBER_ID: "11112" };
  const fresh = { ...atStart };
  await useConnections(settings, fresh);
  assert.deepEqual([fresh.phoneNumberId, fresh.sender.ready, fresh.appSecret], ["11111", true, "real-secret"]);
  fresh.lock = lockWith("another".repeat(5));
  await useConnections(settings, fresh);
  assert.equal(fresh.sender.ready, false);
  assert.equal((await list()).items[0]!.state, "failed");
  await Connection.deleteMany();
  await useConnections(settings, fresh);
  assert.deepEqual([fresh.phoneNumberId, fresh.sender.ready], ["11112", true]);
  await useConnections({ ...settings, GOOGLE_SERVICE_ACCOUNT_JSON: "not json" }, fresh);
  assert.equal(fresh.sheets, null);
});

test("Google: a wrong file is refused, and a good one is used for the sheets at once", async () => {
  deps.sheets = null; deps.sheetsEmail = null;
  const google = (json: string) => add({ kind: "google", name: "Mill's sheets", json });
  assert.match(JSON.stringify((await google('{"web":{}}')).body), /not the key file/);
  assert.match(JSON.stringify((await google(JSON.stringify({ client_email: "a@example.com", private_key: "cut off" }))).body), /private_key in this file is damaged/);
  const check = () => api(cookie, "POST", "/api/settings/sheets/check", { link: "x".repeat(30), tab: "Rates" });
  assert.match(JSON.stringify((await check()).body), /Open Automations, then Connections/);
  let good = false;
  deps.google = (json) => ({ email: (JSON.parse(json) as { client_email: string }).client_email, client: atStart.sheets!, check: async () => { if (!good) throw new Error("Google said: Invalid JWT Signature"); } });
  const json = JSON.stringify({ client_email: "sheets@example.com", private_key: "PRIVATE" });
  assert.match(JSON.stringify((await google(json)).body), /Invalid JWT/);
  assert.equal(deps.sheets, null);
  good = true;
  assert.equal((await google(json)).status, 201);
  assert.equal((await list()).items[0]!.details.email, "sheets@example.com");
  assert.equal(deps.sheetsEmail, "sheets@example.com");
  assert.deepEqual((await check()).body, { headers: ["Date", "Phone"] });
  assert.ok(!JSON.stringify([await list(), await Connection.find().lean()]).includes("PRIVATE"));
});
