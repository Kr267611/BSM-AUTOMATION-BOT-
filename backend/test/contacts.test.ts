import assert from "node:assert/strict";
import { test } from "node:test";
import { fieldValue, keyFrom, phoneFrom, type Filter, type Rule } from "../../shared/contacts.ts";
import { Alert, Contact, Field, HookCall, Hook, Message, Segment } from "../src/models.ts";
import { queryOf } from "../src/services/audience.ts";
import { useApp } from "./app.ts";

const { api, login } = useApp();
const DAY = 24 * 3600_000;

test("phone numbers: Indian ones with and without 91, foreign ones with +, and nothing that is only a part", () => {
  for (const ok of ["9800000001", "09800000001", "+91 98000 00001", "91-9800000001", "0091 9800000001"]) assert.equal(phoneFrom(ok), "919800000001", ok);
  assert.equal(phoneFrom("+971 50 123 4567"), "971501234567");
  for (const no of ["91", "", "98000", "9.80E+09", "98000000011", "+91 98000", "name", "9800000001 / 9800000002"]) assert.equal(phoneFrom(no), null, no);
});

test("field names and values", () => {
  assert.deepEqual([keyFrom("Last order date"), keyFrom("GST No."), keyFrom("2nd phone"), keyFrom("शहर")], ["lastOrderDate", "gstNo", "f2ndPhone", ""]);
  const as = (kind: "number" | "date" | "choice", v: string) => fieldValue({ key: "x", label: "X", kind, choices: ["Gold", "Silver"] }, v);
  assert.deepEqual([as("number", "₹ 1,20,000"), as("number", "ten")], ["120000", null]);
  assert.deepEqual([as("date", "5/3/2026"), as("date", "2026-03-05"), as("date", "31/2/2026"), as("date", "5 March")], ["2026-03-05", "2026-03-05", null, null]);
  assert.deepEqual([as("choice", "gold"), as("choice", "Bronze"), as("choice", " ")], ["Gold", null, ""]);
});

test("import: new, changed, same and skipped rows, without undoing anything", async () => {
  const { cookie } = await login("MIS");
  await Field.create({ key: "limit", label: "Limit", kind: "number" });
  await Contact.create({ phone: "919800000001", name: "Ravi", city: "Surat" }, { phone: "919800000002", name: "Asha", optedOut: true, engagement: "Stop", tags: ["Diwali"] }, { phone: "919800000003", name: "Same", tags: ["Diwali"] });
  const row = (n: number, phone: string, values: Record<string, string> = {}) => ({ row: n, phone, values });
  const res = await api(cookie, "POST", "/api/contacts/import", { tag: "Diwali", rows: [
    row(2, "98000 00001", { name: "", city: "Mumbai", limit: "5,000" }), row(3, "9800000002", { engagement: "Hot", name: "Asha B" }), row(4, "9800000003", { name: "Same" }),
    row(5, "9800000004", { name: "New" }), row(6, "91"), row(7, ""), row(8, "+91 9800000004"), row(9, "9800000005", { limit: "lots" }), row(10, "9800000006", { engagement: "Stop" }),
  ] });
  assert.deepEqual([res.body.added, res.body.updated, res.body.same], [2, 2, 1]);
  assert.deepEqual(res.body.skipped, [
    { row: 6, reason: '"91" is not a full number' }, { row: 7, reason: "No number" }, { row: 8, reason: "Same number as row 5" }, { row: 9, reason: '"lots" does not fit the field "Limit".' },
  ]);
  const by = async (phone: string) => (await Contact.findOne({ phone }))!;
  const ravi = await by("919800000001");
  assert.deepEqual([ravi.name, ravi.city, ravi.custom.get("limit"), [...ravi.tags]], ["Ravi", "Mumbai", "5000", ["Diwali"]]);
  const asha = await by("919800000002");
  assert.deepEqual([asha.name, asha.optedOut, asha.engagement], ["Asha B", true, "Stop"]);
  assert.equal((await by("919800000006")).optedOut, true);
  assert.equal(await Contact.countDocuments(), 5);
  assert.equal((await api(cookie, "POST", "/api/contacts/import", { rows: [row(2, "9800000001", { nonsense: "x" })] })).body.skipped.length, 1);
});

test("adding and changing one contact", async () => {
  const { cookie } = await login("Admin");
  const made = await api(cookie, "POST", "/api/contacts", { phone: "98000 00001", values: { name: "Ravi", engagement: "Hot" }, tags: ["VIP"] });
  assert.deepEqual([made.status, made.body.phone, made.body.engagement, made.body.tags], [201, "919800000001", "Hot", ["VIP"]]);
  assert.equal((await api(cookie, "POST", "/api/contacts", { phone: "9800000001", values: {} })).status, 409);
  assert.equal((await api(cookie, "POST", "/api/contacts", { phone: "98000", values: {} })).status, 422);
  const url = `/api/contacts/${made.body.id}`;
  assert.equal((await api(cookie, "PATCH", url, { values: { engagement: "" } })).body.engagement, null);
  assert.equal((await api(cookie, "PATCH", url, { values: { phone: "1" } })).status, 400);
  assert.deepEqual((await api(cookie, "PATCH", url, { allowOffers: false })).body.optedOut, true);
  // The engagement of someone who said stop does not change on the side.
  assert.equal((await api(cookie, "PATCH", url, { values: { engagement: "Hot" } })).body.engagement, "Stop");
  assert.equal((await api(cookie, "PATCH", url, { allowOffers: true })).body.engagement, null);
  assert.equal((await api(cookie, "PATCH", url, { assignedTo: "0".repeat(24) })).status, 422);
});

test("own fields", async () => {
  const { cookie } = await login("MIS");
  const add = (body: object) => api(cookie, "POST", "/api/contacts/fields", body);
  assert.equal((await add({ label: "Last order", kind: "date" })).body.key, "lastOrder");
  assert.equal((await add({ label: "last Order", kind: "text" })).status, 409);
  assert.equal((await add({ label: "Name", kind: "text" })).status, 409);
  assert.equal((await add({ label: "शहर", kind: "text" })).status, 422);
  assert.equal((await add({ label: "Grade", kind: "choice" })).status, 400);
  await Segment.create({ name: "New", filter: { match: "all", rules: [{ field: "custom.lastOrder", op: "filled", value: "" }] } });
  assert.match((await api(cookie, "DELETE", "/api/contacts/fields/lastOrder")).body.error, /"New"/);
});

test("segments find who they should", async () => {
  const now = new Date("2026-06-15T10:00:00Z");
  await Field.create([{ key: "limit", label: "Limit", kind: "number" }, { key: "lastOrder", label: "Last order", kind: "date" }]);
  await Contact.create([
    { phone: "1", name: "Ravi (Surat)", city: "Surat", tags: ["VIP"], custom: { limit: "9000", lastOrder: "2026-06-10" }, lastInboundAt: new Date(now.getTime() - 2 * DAY), engagement: "Hot" },
    { phone: "2", name: "Asha", city: "surat", custom: { limit: "10000", lastOrder: "2026-01-10" }, lastInboundAt: new Date(now.getTime() - 40 * DAY) },
    { phone: "3", name: "Dev", city: "Mumbai", tags: ["VIP", "Old"], custom: { limit: "" } },
  ]);
  const found = async (match: Filter["match"], ...rules: [string, Rule["op"], string?][]) => (await Contact.find(await queryOf({ match, rules: rules.map(([field, op, value = ""]) => ({ field, op, value })) }, now)).sort({ phone: 1 })).map((c) => c.phone).join("");
  assert.equal(await found("all", ["city", "is", "SURAT"]), "12");
  assert.equal(await found("all", ["city", "isNot", "Surat"]), "3");
  assert.equal(await found("all", ["name", "has", "(sur"]), "1");
  assert.equal(await found("all", ["tags", "is", "vip"]), "13");
  assert.equal(await found("all", ["tags", "isNot", "VIP"]), "2");
  assert.equal(await found("all", ["tags", "empty"]), "2");
  assert.equal(await found("all", ["tags", "filled"]), "13");
  assert.equal(await found("all", ["engagement", "empty"]), "23");
  assert.equal(await found("all", ["custom.limit", "atLeast", "9500"]), "2");
  assert.equal(await found("all", ["custom.limit", "atMost", "9500"]), "1");
  assert.equal(await found("all", ["custom.limit", "is", "10000"]), "2");
  assert.equal(await found("all", ["custom.limit", "empty"]), "3");
  assert.equal(await found("all", ["custom.lastOrder", "within", "30"]), "1");
  assert.equal(await found("all", ["custom.lastOrder", "before", "30"]), "2");
  // Also those of whom no date is known.
  assert.equal(await found("all", ["custom.lastOrder", "notWithin", "30"]), "23");
  assert.equal(await found("all", ["lastInboundAt", "notWithin", "7"]), "23");
  assert.equal(await found("all", ["lastInboundAt", "within", "7"]), "1");
  assert.equal(await found("all", ["lastInboundAt", "before", "7"]), "2");
  assert.equal(await found("all", ["lastInboundAt", "empty"]), "3");
  assert.equal(await found("all", ["city", "is", "surat"], ["custom.limit", "atLeast", "9500"]), "2");
  assert.equal(await found("any", ["city", "is", "mumbai"], ["engagement", "is", "Hot"]), "13");
  await assert.rejects(found("all", ["custom.gone", "is", "x"]), /no longer exists/);
  await assert.rejects(found("all", ["custom.limit", "atLeast", "many"]), /needs a number/);
  await assert.rejects(found("all"), /at least one rule/);
});

test("segments and tags through the API", async () => {
  const { cookie } = await login("Admin");
  await Contact.create({ phone: "1", city: "Surat", tags: ["B", "A"] }, { phone: "2", city: "Mumbai" });
  const filter = { match: "all", rules: [{ field: "city", op: "is", value: "Surat" }] };
  assert.equal((await api(cookie, "POST", "/api/contacts/segments/count", { filter })).body.count, 1);
  const { id } = (await api(cookie, "POST", "/api/contacts/segments", { name: "Surat", filter })).body;
  const setup = (await api(cookie, "GET", "/api/contacts/setup")).body;
  assert.deepEqual([setup.tags, setup.segments], [["A", "B"], [{ id, name: "Surat", filter, count: 1, createdAt: setup.segments[0].createdAt }]]);
  assert.ok(Date.now() - Date.parse(setup.segments[0].createdAt) < 60_000);
  const list = (await api(cookie, "GET", `/api/contacts?segment=${id}`)).body;
  assert.deepEqual([list.total, list.items.length], [1, 1]);
  assert.equal((await api(cookie, "GET", "/api/contacts?tag=A")).body.total, 1);
  assert.equal((await api(cookie, "GET", `/api/contacts/all?segment=${id}`)).body.length, 1);
});

test("the same change for many: tags, assigning, and deleting without forgetting who said stop", async () => {
  const [mis, sales] = [await login("MIS"), await login("Sales")];
  const [a, b, c] = await Contact.create([{ phone: "1" }, { phone: "2", optedOut: true }, { phone: "3" }]);
  const ids = [a, b].map((x) => String(x!._id));
  const bulk = (cookie: string, body: object) => api(cookie, "POST", "/api/contacts/bulk", { ids, ...body });
  assert.equal((await bulk(sales.cookie, { action: "delete" })).status, 403);
  assert.equal((await bulk(mis.cookie, { action: "tag", tag: "New" })).body.done, 2);
  assert.equal((await bulk(mis.cookie, { action: "assign", userId: sales.id })).body.done, 2);
  assert.equal((await api(sales.cookie, "GET", "/api/contacts")).body.total, 2);
  assert.equal((await bulk(mis.cookie, { action: "untag", tag: "New" })).body.done, 2);
  await Message.create({ contactId: a!._id, direction: "in", kind: "text", text: "x", status: "received", at: new Date() });
  await Alert.create({ userId: mis.id, contactId: a!._id, text: "x" });
  assert.deepEqual((await bulk(mis.cookie, { action: "delete" })).body, { done: 1, kept: 1 });
  assert.deepEqual((await Contact.find().sort({ phone: 1 })).map((x) => x.id), [b!.id, c!.id]);
  assert.deepEqual([await Message.countDocuments(), await Alert.countDocuments()], [0, 0]);
});

test("another app hears about one changed contact, but not about each row of an import", async () => {
  const { cookie } = await login("Admin");
  await Hook.create({ name: "Stock app", url: "https://example.com/x", secret: "s", events: ["contact.added", "contact.changed"], active: true });
  await api(cookie, "POST", "/api/contacts/import", { rows: [{ row: 2, phone: "9800000009", values: {} }] });
  assert.equal(await HookCall.countDocuments(), 0);
  const { id } = (await api(cookie, "POST", "/api/contacts", { phone: "9800000001", values: { name: "Ravi" } })).body;
  await api(cookie, "PATCH", `/api/contacts/${id}`, { values: { city: "Surat" } });
  const bodies = (await HookCall.find().sort({ at: 1 })).map((h) => JSON.parse(h.body));
  assert.deepEqual(bodies.map((b) => [b.event, b.data.phone, b.data.city]), [["contact.added", "919800000001", ""], ["contact.changed", "919800000001", "Surat"]]);
});
