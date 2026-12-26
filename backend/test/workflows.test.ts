import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { RunPage, WorkflowFull, WorkflowRow, WorkflowStats } from "../../shared/api.ts";
import { DEFAULT_ACCESS } from "../../shared/access.ts";
import { kindOf, knownWords, validateFlow, type Box, type Flow, type TemplateInfo } from "../../shared/flow.ts";
import { emptyTemplate, type TemplateContent } from "../../shared/template.ts";
import { readDate, shiftDate, writeDate } from "../src/engine/dates.ts";
import { wordsFrom } from "../src/engine/incoming.ts";
import { Alert, Contact, HookCall, Message, RoleAccess, SheetRow, Template, Workflow, WorkflowRun, type TemplateFields } from "../src/models.ts";
import type { Deps } from "../src/services/conversation.ts";
import { handleStatus } from "../src/services/conversation.ts";
import { runWorkflows } from "../src/services/workflowRuns.ts";
import { workflowStarters } from "../src/starters.ts";
import { MetaError } from "../src/whatsapp/graph.ts";
import { useApp } from "./app.ts";
import { box, flow } from "./helpers.ts";

const app = useApp();
const { api, login, upload, world, deps } = app;
const later = (minutes: number): Deps => ({ ...deps, now: () => new Date(Date.now() + minutes * 60_000) });

let cookie = "", id = "";
beforeEach(async () => { ({ cookie, id } = await login("Admin")); });

const template = async (name: string, body = "Hello {{1}}", extra: Partial<Omit<TemplateFields, "content">> & { content?: Partial<TemplateContent> } = {}) =>
  String((await Template.create({ name, language: "en", category: "UTILITY", status: "Approved", ...extra, content: { ...emptyTemplate(), body, ...extra.content } }))._id);
const sheet = (value: string) => box("row", "sheet", { link: "x".repeat(30), tab: "Runs", columns: [{ id: "c", header: "Name", value }] });
const trigger = (names: string[], party = "{{phone}}") => box("start", "trigger", { party, fields: names.map((name, i) => ({ id: `f${i}`, name, example: "" })) });
const send = (boxId: string, templateId: string, value = "{{name}}", extra = {}) => box(boxId, "template", { templateId, values: { "body:1": value }, ...extra });

/** Made, saved and switched on, as on the canvas. */
async function live(f: Flow, name = "Scores"): Promise<{ id: string; path: string }> {
  const made = (await api(cookie, "POST", "/api/workflows", { name })).body as WorkflowFull;
  assert.equal((await api(cookie, "PUT", `/api/workflows/${made.id}`, { name, flow: f, version: made.version })).status, 200);
  const on = await api(cookie, "POST", `/api/workflows/${made.id}/active`, { active: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  return { id: made.id, path: new URL(made.address!).pathname };
}
const call = (path: string, body: unknown) => api("", "POST", path, body);
const runs = async (query = "") => ((await api(cookie, "GET", `/api/workflows/runs${query}`)).body as RunPage).items;
const names = () => world.sent.map((s) => (s.content as { template: { name: string } }).template.name);

test("what another program sends becomes words, whatever its shape", () => {
  assert.deepEqual(wordsFrom({ phone: 9800000001, "Employee name": "Ravi", ok: true, none: null, address: { city: "Surat", "pin code": "395" }, items: [{ sku: "A" }, "B"], "1st": "x" }),
    { phone: "9800000001", Employee_name: "Ravi", ok: "true", none: "", address_city: "Surat", address_pin_code: "395", items_1_sku: "A", items_2: "B", f1st: "x" });
  assert.deepEqual(wordsFrom({ "नाम": "रवि", constructor: "x" }), { field1: "रवि", constructor: "x" });
  assert.equal(Object.keys(wordsFrom(Object.fromEntries(Array.from({ length: 900 }, (_, i) => [`a${i}`, i])))).length, 200);
});

test("dates are read as people write them, in Indian time", () => {
  const iso = (text: string) => readDate(text)?.toISOString() ?? null;
  for (const text of ["2026-12-26", "26/12/2026", "26-12-26", "26 Dec 2026", "26 December, 2026", "26-Dec-2026", "2026-12-26T00:00:00+05:30", "2026-12-25T18:30:00.000Z"]) assert.equal(iso(text), "2026-12-25T18:30:00.000Z", text);
  assert.equal(iso("26 Dec 2026, 4:30 pm"), "2026-12-26T11:00:00.000Z");
  assert.equal(iso("26/12/2026 16:30:15"), "2026-12-26T11:00:00.000Z");
  for (const text of ["", "tomorrow", "31/02/2026", "2026-13-01", "26 Foo 2026", "26/12/2026 25:00"]) assert.equal(iso(text), null, text);
  const shifted = (text: string, way: "after" | "before", amount: number, unit: "minutes" | "hours" | "days" | "months") => writeDate(shiftDate(readDate(text)!, { way, amount, unit }), "dayTime");
  assert.equal(shifted("26 Dec 2026", "after", 7, "days"), "2 Jan 2027, 12:00 am");
  assert.equal(shifted("31/01/2026", "after", 1, "months"), "28 Feb 2026, 12:00 am");
  assert.equal(shifted("31/03/2026", "before", 13, "months"), "28 Feb 2025, 12:00 am");
  assert.equal(shifted("26 Dec 2026", "before", 90, "minutes"), "25 Dec 2026, 10:30 pm");
  const at = readDate("2026-12-06")!;
  assert.deepEqual([writeDate(at, "day"), writeDate(at, "numbers"), writeDate(at, "iso")], ["6 Dec 2026", "06/12/2026", "2026-12-06"]);
  assert.equal(readDate(writeDate(at, "dayTime"))!.getTime(), at.getTime());
});

test("the checks of a workflow", () => {
  const info: TemplateInfo = { id: "a".repeat(24), name: "score", status: "Approved", unsupported: null, content: { ...emptyTemplate(), body: "Hi {{1}} there" } };
  const errors = (f: Flow, templates = [info]) => validateFlow(f, templates).filter((p) => p.level === "error").map((p) => p.text).join(" | ");
  const start = trigger(["phone", "name"]);
  const good = flow([start, send("t", info.id)], "start>t");
  assert.equal(kindOf(good), "workflow");
  assert.deepEqual(validateFlow(good, [info]), []);
  assert.match(errors(good, []), /no longer exists/);
  assert.match(errors(good, [{ ...info, status: "Paused" }]), /not approved "score"/);
  assert.match(errors(good, [{ ...info, content: { ...info.content, header: { kind: "image", text: "" } } }]), /picture or file/);
  assert.match(errors(flow([start, send("t", info.id, " ")], "start>t")), /goes into \{\{1\}\}/);
  assert.match(errors(flow([start, box("t", "template")], "start>t")), /Choose a template/);
  assert.match(errors(flow([trigger(["phone"], ""), send("t", info.id)], "start>t")), /which field has the party's number/);
  assert.equal(errors(flow([trigger(["phone"], ""), send("t", info.id, "x", { to: "9800000001" })], "start>t")), "");
  assert.match(errors(flow([trigger(["phone", "phone", "2nd"]), sheet("x")], "start>row")), /"2nd" cannot be used.*"phone" is there twice/);
  assert.match(errors(flow([start], "")), /not connected/);
  assert.match(errors(flow([start, box("q", "question", { text: "?" })], "start>q")), /does not work in a workflow/);
  assert.match(errors(flow([start, box("d", "date", { saveAs: "due", amount: 1.5 })], "start>d")), /whole number/);
  assert.match(errors(flow([start, sheet("a"), box("g", "goto", { boxId: "row" })], "start>row", "row>g")), /never stop\. Remove the line back/);
  assert.match(validateFlow(flow([start, sheet("{{message}} {{name}}")], "start>row"))[0]!.text, /Nothing in this workflow fills \{\{message\}\}/);
  assert.ok(knownWords(flow([box("start", "trigger", { on: "complaint.closed" })])).has("complaintNo"));
});

test("a score comes in, a date is worked out, and each band gets its own template", async () => {
  const [low, mid, high] = [await template("low", "{{1}}, until"), await template("mid", "{{1}} mid"), await template("high", "{{1}} high")];
  const f = workflowStarters.bands();
  f.boxes.forEach((b) => { if (b.type === "template") Object.assign(b.data, { templateId: { send1: low, send2: mid, send3: high }[b.id], values: { "body:1": "{{name}}: {{score}} until {{untilDate}}" } }); });
  const w = await live(f);
  const answer = await call(w.path, [{ phone: "9800000001", name: "Ravi", score: "-35", date: "2026-12-20" }, { phone: "+91 98000 00002", name: "Asha", score: 35, date: "20/12/2026" }, { phone: 9800000003, name: "Meera", score: "1,200", date: "20 Dec 2026" }]);
  assert.deepEqual([answer.status, answer.body], [200, { ok: true, runs: 3 }]);
  await runWorkflows(deps);
  assert.deepEqual(names().sort(), ["high", "low", "mid"]);
  assert.deepEqual(world.sent.find((s) => s.to.phone === "919800000002")!.content, { template: { name: "mid", language: { code: "en" }, components: [{ type: "body", parameters: [{ type: "text", text: "Asha: 35 until 26 Dec 2026" }] }] } });
  assert.equal((await Contact.findOne({ phone: "919800000001" }))!.name, "Ravi");

  const [run] = (await runs()).filter((r) => r.contact?.name === "Asha");
  assert.deepEqual([run!.status, run!.steps.map((s) => [s.title, s.text])], ["done", [["2. Change date", "untilDate = 26 Dec 2026"], ["3. Check value", "35: 20 to 50"], ["5. Send template", "mid to Asha"]]]);
  assert.equal(run!.steps[2]!.message, "Asha: 35 until 26 Dec 2026 mid");
  const chat = (await api(cookie, "GET", `/api/chats/${run!.contact!.id}`)).body;
  assert.equal(chat.messages[0].by, "Scores");
});

test("the address: only its own workflow, a readable body, and an example even while it is off", async () => {
  const t = await template("hello");
  const w = await live(flow([trigger(["phone", "name"]), send("t", t)], "start>t"));
  assert.equal((await call("/webhooks/workflow/nothing", { phone: "1" })).status, 404);
  for (const bad of [[], {}, "text", [1, 2], null]) assert.equal((await call(w.path, bad)).status, 400, JSON.stringify(bad));
  assert.equal((await call(w.path, Array.from({ length: 501 }, () => ({ a: 1 })))).status, 413);
  assert.equal((await fetch(app.base + w.path)).status, 405);

  await api(cookie, "POST", `/api/workflows/${w.id}/active`, { active: false });
  const form = await fetch(app.base + w.path, { method: "POST", body: new URLSearchParams({ phone: "9800000001", name: "Ravi" }) });
  assert.equal((await form.json() as { runs: number }).runs, 0);
  assert.deepEqual((await api(cookie, "GET", `/api/workflows/${w.id}/sample`)).body.data, { phone: "9800000001", name: "Ravi" });
  assert.equal(await WorkflowRun.countDocuments(), 0);
  assert.equal((await api(cookie, "POST", `/api/workflows/${w.id}/run`, { data: { phone: "9800000001" } })).status, 409);

  const next = (await api(cookie, "POST", `/api/workflows/${w.id}/address`)).body as WorkflowFull;
  assert.equal((await call(w.path, { phone: "1" })).status, 404);
  assert.equal((await call(new URL(next.address!).pathname, { phone: "1" })).status, 200);
});

test("a message that WhatsApp refuses for now goes out later, and what was done before is not repeated", async () => {
  const t = await template("hello");
  const w = await live(flow([trigger(["phone", "name"]), sheet("{{name}}"), send("t", t)], "start>row", "row>t"));
  world.refuse = () => new MetaError("Too fast", 130429);
  await call(w.path, { phone: "9800000001", name: "Ravi" });
  await runWorkflows(deps);
  await runWorkflows(deps);
  let [run] = await runs();
  assert.deepEqual([run!.status, run!.error, run!.steps.length, await Message.countDocuments()], ["waiting", "Too fast", 2, 0]);
  assert.ok(run!.nextTryAt);
  world.refuse = () => null;
  await runWorkflows(later(2));
  [run] = await runs();
  assert.deepEqual([run!.status, run!.error, run!.steps.map((s) => s.text)], ["done", null, ['Row for "Runs": Ravi', "hello to Ravi"]]);
  assert.deepEqual([await SheetRow.countDocuments(), names()], [1, ["hello"]]);
});

test("after the last try it fails, and a person can try again from that box", async () => {
  const t = await template("hello");
  const w = await live(flow([trigger(["phone", "name"]), sheet("{{name}}"), send("t", t)], "start>row", "row>t"));
  world.refuse = () => new MetaError("Payment problem", 131042);
  await call(w.path, { phone: "9800000001", name: "Ravi" });
  for (const minutes of [0, 2, 5, 10, 30, 60]) await runWorkflows(later(minutes));
  const [run] = await runs("?status=failed");
  assert.deepEqual([run!.error, (await WorkflowRun.findById(run!.id))!.tries, await Message.countDocuments({ status: "failed" })], ["Payment problem", 5, 1]);
  assert.deepEqual((await api(cookie, "GET", "/api/workflows")).body.map((r: WorkflowRow) => [r.lastRun!.status, r.lastRun!.error, r.templates]), [["failed", "Payment problem", ["hello"]]]);
  world.refuse = () => null;
  assert.equal((await api(cookie, "POST", `/api/workflows/runs/${run!.id}/retry`)).status, 200);
  assert.equal((await api(cookie, "POST", `/api/workflows/runs/${run!.id}/retry`)).status, 409);
  await runWorkflows(deps);
  assert.deepEqual([(await runs())[0]!.status, await SheetRow.countDocuments(), names()], ["done", 1, ["hello"]]);
});

test("not sent: the reason is clear, and its line is taken when there is one", async () => {
  const offer = await template("offer", "Hi {{1}}", { category: "MARKETING" });
  const tell = box("tell", "alert", { userIds: [id], text: "Call {{name}} on {{phone}}" });
  const w = await live(flow([trigger(["phone", "name"]), send("t", offer), tell], "start>t", "t/failed>tell"));
  await Contact.create({ phone: "919800000001", name: "Ravi", optedOut: true });
  await call(w.path, [{ phone: "9800000001" }, { phone: "12", name: "Short" }, { phone: "9800000003" }]);
  await runWorkflows(deps);
  assert.deepEqual([world.sent.length, (await Alert.find().sort({ text: 1 })).map((a) => a.text)], [0, ["Call  on 9800000003", "Call Ravi on 9800000001", "Call Short on 12"]]);
  assert.deepEqual((await runs()).map((r) => r.steps[0]!.text).sort(), ['Not sent: "12" is not a full phone number', "Not sent: Nothing to put into {{1}}", "Not sent: They asked for no offers"]);
  const home = (await api(cookie, "GET", "/api/home")).body;
  assert.deepEqual(home.alerts.map((a: { contactName: string }) => a.contactName).sort(), ["919800000003", "Automations", "Ravi"]);

  const plain = await live(flow([trigger(["phone", "name"]), send("t", offer)], "start>t"), "Plain");
  await call(plain.path, { phone: "9800000001" });
  await runWorkflows(deps);
  assert.deepEqual((await runs(`?workflow=${plain.id}`)).map((r) => [r.status, r.error]), [["failed", "They asked for no offers"]]);
});

test("things that happen in the app start a workflow, but what a workflow does itself does not", async () => {
  const t = await template("closed", "Complaint {{1}} closed");
  await live(flow([box("start", "trigger", { on: "complaint.closed" }), send("t", t, "{{complaintNo}}")], "start>t"), "Closed");
  await live(flow([box("start", "trigger", { on: "contact.added" }), box("s", "save", { to: "contact", field: "city", value: "Surat" })], "start>s"), "New");
  await live(flow([box("start", "trigger", { on: "contact.changed" }), box("s", "save", { to: "contact", field: "salesAgent", value: "{{salesAgent}}+" })], "start>s"), "Changed");
  const contact = (await api(cookie, "POST", "/api/contacts", { phone: "9800000001", values: { name: "Ravi" } })).body;
  await runWorkflows(deps);
  await runWorkflows(deps);
  let kept = (await Contact.findById(contact.id))!;
  assert.deepEqual([kept.city, kept.salesAgent], ["Surat", ""]);
  assert.equal((await api(cookie, "PATCH", `/api/contacts/${contact.id}`, { values: { name: "Ravi K" } })).status, 200);
  await runWorkflows(deps);
  await runWorkflows(deps);
  kept = (await Contact.findById(contact.id))!;
  assert.equal(kept.salesAgent, "+");

  const complaint = (await api(cookie, "POST", "/api/complaints", { contactId: contact.id, area: "Office", machineNo: "", category: "", issue: "Light" })).body;
  await api(cookie, "PATCH", `/api/complaints/${complaint.id}`, { status: "Closed" });
  await api(cookie, "PATCH", `/api/complaints/${complaint.id}`, { note: "Thanked" });
  await runWorkflows(deps);
  assert.equal(world.sent.length, 1);
  assert.match(JSON.stringify(world.sent[0]!.content), new RegExp(complaint.no));
  assert.equal(await HookCall.countDocuments(), 0);
});

test("a picture for the heading is uploaded once for many runs", async () => {
  const file = (await upload(cookie, "a.jpg", "image/jpeg")).body.id;
  const t = await template("look", "Hi {{1}}", { content: { header: { kind: "image", text: "" } } });
  const w = await live(flow([trigger(["phone", "name"]), send("t", t, "{{name}}", { fileId: file })], "start>t"));
  await call(w.path, { phone: "9800000001", name: "A" });
  await runWorkflows(deps);
  await call(w.path, { phone: "9800000002", name: "B" });
  await runWorkflows(deps);
  assert.deepEqual([world.sent.length, world.uploads.length], [2, 1]);
});

test("runs of a workflow that was switched off, and runs that a stopped server left behind, do not send", async () => {
  const t = await template("hello");
  const w = await live(flow([trigger(["phone", "name"]), send("t", t)], "start>t"));
  await call(w.path, { phone: "9800000001", name: "A" });
  await api(cookie, "POST", `/api/workflows/${w.id}/active`, { active: false });
  await WorkflowRun.create({ workflowId: w.id, status: "running", triedAt: new Date(Date.now() - 10 * 60_000), at: new Date(0) });
  await runWorkflows(deps);
  const [off, lost] = await runs();
  assert.match(off!.error!, /switched off before this run/);
  assert.match(lost!.error!, /server stopped in the middle/);
  assert.equal(world.sent.length, 0);
});

test("a test run tells what would happen, and changes nothing", async () => {
  const t = await template("hello", "Hello {{1}}", { status: "Draft" });
  await Contact.create({ phone: "919800000001", name: "Ravi", city: "Surat" });
  const f = flow([trigger(["phone", "score"]), box("c", "check", { value: "{{score}}", rules: [{ id: "a", op: "atMost", a: "20", b: "" }] }), send("t", t, "{{name}} of {{city}}"),
    box("n", "counter", { name: "x", saveAs: "no", digits: 2 }), box("s", "save", { to: "contact", field: "last", value: "{{score}}" }), sheet("{{no}} {{last}}"), box("tell", "alert", { userIds: [id], text: "Hi" })],
  "start>c", "c/rule:a>t", "t>n", "n>s", "s>row", "row>tell");
  const res = (await api(cookie, "POST", "/api/workflows/test", { flow: f, data: { phone: "98000 00001", score: "12" } })).body;
  assert.equal(res.error, null);
  assert.deepEqual(res.steps.map((s: { text: string }) => s.text), ["12: 20 or less", "Would send hello to Ravi", "no = 01", "Would save on the contact: last = 12", 'Would add a row to "Runs": Name = 01 12', "Would alert 1 person: Hi"]);
  assert.equal(res.steps[1].message, "Hello Ravi of Surat");
  assert.deepEqual([world.sent.length, await SheetRow.countDocuments(), await Alert.countDocuments(), await WorkflowRun.countDocuments(), (await Contact.findOne())!.custom.size], [0, 0, 0, 0, 0]);
  const bad = (await api(cookie, "POST", "/api/workflows/test", { flow: f, data: { phone: "12", score: "12" } })).body;
  assert.deepEqual([bad.error, bad.steps.at(-1).boxId], ['"12" is not a full phone number', "t"]);
  assert.equal((await api(cookie, "POST", "/api/bots/test", { flow: f, state: null, contact: {}, input: { kind: "text", text: "x" }, firstOfDay: true })).status, 400);
});

test("roles: looking and testing with See, everything else with Change, and the address only for the second", async () => {
  const mis = await login("MIS");
  assert.equal(DEFAULT_ACCESS.MIS.workflows, "change");
  const t = await template("hello");
  const w = await live(flow([trigger(["phone", "name"]), send("t", t)], "start>t"));
  await RoleAccess.create({ _id: "MIS", access: { ...DEFAULT_ACCESS.MIS, workflows: "see", bots: "see" } });
  const seen = (await api(mis.cookie, "GET", `/api/workflows/${w.id}`)).body as WorkflowFull;
  assert.equal(seen.address, null);
  assert.equal((await api(mis.cookie, "POST", "/api/workflows/test", { flow: seen.flow, data: {} })).status, 200);
  assert.equal((await api(mis.cookie, "POST", "/api/bots/test", { flow: flow([box("start", "start")]), state: null, contact: {}, input: { kind: "text", text: "x" }, firstOfDay: true })).status, 200);
  for (const [method, path] of [["POST", ""], ["PUT", `/${w.id}`], ["POST", `/${w.id}/active`], ["POST", `/${w.id}/run`], ["POST", `/${w.id}/address`], ["POST", `/${w.id}/copy`], ["DELETE", `/${w.id}`], ["POST", `/runs/${w.id}/retry`]] as const) assert.equal((await api(mis.cookie, method, `/api/workflows${path}`, {})).status, 403, path);
  assert.equal((await api((await login("Sales")).cookie, "GET", "/api/workflows")).status, 403);
  assert.equal((await api("", "GET", "/api/workflows")).status, 401);
});

test("saving, copying, deleting, and a template that a workflow still needs", async () => {
  const t = await template("hello");
  const f = flow([trigger(["phone", "name"]), send("t", t)], "start>t");
  const w = await live(f);
  assert.equal((await api(cookie, "PUT", `/api/workflows/${w.id}`, { name: "Old", flow: f, version: 1 })).status, 409);
  const broken = await api(cookie, "PUT", `/api/workflows/${w.id}`, { name: "x", flow: flow([trigger(["phone"])]), version: 2 });
  assert.deepEqual([broken.status, broken.body.problems.length], [422, 1]);
  assert.equal((await api(cookie, "PUT", `/api/workflows/${w.id}`, { name: "x", flow: flow([box("start", "start")]), version: 2 })).status, 400);
  const inUse = await api(cookie, "DELETE", `/api/templates/${t}`);
  assert.deepEqual([inUse.status, /"Scores" still needs/.test(inUse.body.error)], [409, true]);

  const copy = (await api(cookie, "POST", `/api/workflows/${w.id}/copy`)).body as WorkflowFull;
  assert.deepEqual([copy.name, copy.active, new URL(copy.address!).pathname === w.path], ["Scores (copy)", false, false]);
  await call(w.path, { phone: "9800000001", name: "A" });
  assert.equal((await api(cookie, "DELETE", `/api/workflows/${w.id}`)).status, 204);
  assert.deepEqual([await Workflow.countDocuments(), await WorkflowRun.countDocuments()], [1, 0]);
  for (const start of ["empty", "bands", "closed"] as const) {
    const made = (await api(cookie, "POST", "/api/workflows", { name: start, start })).body as WorkflowFull;
    assert.equal(kindOf(made.flow), "workflow");
    const left = validateFlow(made.flow).filter((p) => p.boxId && p.level === "error").map((p) => made.flow.boxes.find((b: Box) => b.id === p.boxId)!.type);
    assert.deepEqual([...new Set(left)].sort(), { empty: ["trigger"], bands: ["template"], closed: ["alert", "template"] }[start]);
  }
});

test("analytics: runs, failures, and how far the messages came", async () => {
  const t = await template("hello");
  const w = await live(flow([trigger(["phone", "name"]), send("t", t)], "start>t"));
  await live(flow([trigger(["a"], ""), sheet("{{a}}")], "start>row"), "Idle");
  await call(w.path, [{ phone: "9800000001", name: "A" }, { phone: "9800000002", name: "B" }, { phone: "1", name: "C" }]);
  await runWorkflows(deps);
  await handleStatus({ type: "status", id: world.sent[0]!.id, status: "read", error: null, billing: null });
  const s = (await api(cookie, "GET", "/api/workflows/analytics?days=7")).body as WorkflowStats;
  assert.deepEqual([s.runs, s.failed, s.messages, s.days.length, s.days.at(-1)!.count], [3, 1, { sent: 2, delivered: 1, read: 1 }, 7, 3]);
  assert.deepEqual(s.workflows.map((x) => [x.name, x.active, x.runs, x.failed, x.sent]), [["Scores", true, 3, 1, 2], ["Idle", true, 0, 0, 0]]);
});
