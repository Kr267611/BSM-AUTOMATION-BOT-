import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { AREAS, DEFAULT_ACCESS, FULL, type Area } from "../../shared/access.ts";
import { Contact, HookCall } from "../src/models.ts";
import { hookUrlProblem, runHookCalls, tell } from "../src/services/hooks.ts";
import { useApp } from "./app.ts";

const { api, login } = useApp();

test("the Admin decides what a role may do, and it counts at once", async () => {
  const [admin, sales] = [await login("Admin"), await login("Sales")];
  await Contact.create({ phone: "1", name: "Someone" });
  assert.deepEqual((await api(sales.cookie, "GET", "/api/me")).body.access, DEFAULT_ACCESS.Sales);
  assert.deepEqual((await api(admin.cookie, "GET", "/api/me")).body.access, FULL);
  assert.equal((await api(sales.cookie, "GET", "/api/contacts")).body.total, 0);
  assert.equal((await api(sales.cookie, "PUT", "/api/team/roles/Sales", FULL)).status, 403);
  assert.equal((await api(admin.cookie, "PUT", "/api/team/roles/Admin", DEFAULT_ACCESS.Sales)).status, 404);
  assert.equal((await api(admin.cookie, "PUT", "/api/team/roles/Sales", { ...DEFAULT_ACCESS.Sales, everyone: "change" })).status, 400);
  const access = { ...DEFAULT_ACCESS.Sales, everyone: "see", bots: "see" };
  assert.equal((await api(admin.cookie, "PUT", "/api/team/roles/Sales", access)).status, 200);
  assert.deepEqual((await api(admin.cookie, "GET", "/api/team/roles")).body.Sales, access);
  assert.equal((await api(sales.cookie, "GET", "/api/contacts")).body.total, 1);
  assert.equal((await api(sales.cookie, "GET", "/api/bots")).status, 200);
  assert.equal((await api(sales.cookie, "POST", "/api/bots", { name: "x" })).status, 403);
});

test("every page behind a role refuses who may not see it", async () => {
  const { cookie } = await login("CRM");
  for (const path of ["bots", "campaigns", "costs", "activity", "settings", "settings/hooks", "team", "team/roles", "contacts/all"]) assert.equal((await api(cookie, "GET", `/api/${path}`)).status, 403, path);
  for (const path of ["chats", "contacts", "contacts/setup", "complaints", "templates", "replies", "team/names", "home"]) assert.equal((await api(cookie, "GET", `/api/${path}`)).status, 200, path);
  for (const path of ["bots", "campaigns", "costs", "activity", "settings", "team", "chats", "contacts", "complaints", "templates", "replies", "home", "uploads/x", "files/x"]) assert.equal((await api("", "GET", `/api/${path}`)).status, 401, path);
});

test("costs: rates can be set, by who may", async () => {
  const [admin, mis] = [await login("Admin"), await login("MIS")];
  const rates = { marketing: 1, marketing_lite: 1, utility: 0.2, authentication: 0.2, service: 0 };
  assert.equal((await api(mis.cookie, "PUT", "/api/costs/rates", rates)).status, 403);
  assert.equal((await api(admin.cookie, "PUT", "/api/costs/rates", { ...rates, service: -1 })).status, 400);
  assert.equal((await api(admin.cookie, "PUT", "/api/costs/rates", rates)).status, 200);
  assert.deepEqual((await api(mis.cookie, "GET", "/api/costs?days=7")).body, { rates, total: 0, kinds: [], campaigns: [] });
  assert.deepEqual((await api(admin.cookie, "GET", "/api/activity")).body.items.map((a: { who: string; text: string }) => [a.who, a.text]), [["Admin", "Changed the message rates"]]);
});

test("other apps: only public addresses, a signature, and a new try after a failure", async () => {
  for (const bad of ["http://example.com", "https://localhost/x", "https://10.0.0.1/", "https://[::1]/", "https://db.internal/", "nonsense", "https://intranet/", "https://2130706433/"]) assert.ok(hookUrlProblem(bad), bad);
  assert.equal(hookUrlProblem("https://example.com/hook?x=1"), null);

  const { cookie } = await login("Admin");
  assert.equal((await api(cookie, "POST", "/api/settings/hooks", { name: "App", url: "https://localhost/", events: ["contact.added"] })).status, 400);
  const hook = (await api(cookie, "POST", "/api/settings/hooks", { name: "App", url: "https://example.com/hook", events: ["contact.added"] })).body;
  await tell("contact.added", { name: "Ravi" });
  await tell("contact.changed", { name: "Ravi" });
  const calls: { url: string; body: string; signature: string }[] = [];
  let status = 500;
  const fetchFn = (async (url: string, init: RequestInit) => { calls.push({ url, body: init.body as string, signature: new Headers(init.headers).get("x-signature-256")! }); return new Response("", { status }); }) as typeof fetch;
  await runHookCalls(new Date(), fetchFn);
  await runHookCalls(new Date(), fetchFn);
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.signature, `sha256=${createHmac("sha256", hook.secret).update(calls[0]!.body).digest("hex")}`);
  assert.deepEqual(JSON.parse(calls[0]!.body).data, { name: "Ravi" });
  const row = async () => (await api(cookie, "GET", "/api/settings/hooks")).body[0];
  assert.deepEqual([(await row()).lastError, (await row()).waiting], ["It answered 500", 1]);
  status = 200;
  await runHookCalls(new Date(Date.now() + 3600_000), fetchFn);
  assert.deepEqual([calls.length, (await row()).lastError, (await row()).waiting], [2, null, 0]);
  await tell("contact.added", { name: "Asha" });
  await api(cookie, "DELETE", `/api/settings/hooks/${hook.id}`);
  await runHookCalls(new Date(), fetchFn);
  assert.deepEqual([calls.length, await HookCall.countDocuments({ status: "waiting" })], [2, 0]);
});

test("every role starts with levels that the grid offers, so that the grid can save them", async () => {
  for (const access of [FULL, ...Object.values(DEFAULT_ACCESS)]) for (const [area, level] of Object.entries(access)) assert.ok(AREAS[area as Area].levels.includes(level), `${area}: ${level}`);
  const { cookie } = await login("Admin");
  const { MIS } = (await api(cookie, "GET", "/api/team/roles")).body;
  assert.equal((await api(cookie, "PUT", "/api/team/roles/MIS", { ...MIS, costs: "change" })).status, 200);
});
