/** The boxes of a workflow that deal with time, sheets and other programs. */
import assert from "node:assert/strict";
import http, { type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { beforeEach, test } from "node:test";
import type { RunPage, RunStep, WorkflowFull, WorkflowRow } from "../../shared/api.ts";
import { DEFAULT_ACCESS } from "../../shared/access.ts";
import { knownWords, validateFlow, type BoxData, type Flow, type RuleOp } from "../../shared/flow.ts";
import { newSchedule, nextTime, scheduleText, type Schedule } from "../../shared/schedule.ts";
import { emptyTemplate } from "../../shared/template.ts";
import { columnWords } from "../../shared/words.ts";
import { endOfWait } from "../src/engine/dates.ts";
import { fits, rowsThatFit } from "../src/engine/rules.ts";
import { Alert, Contact, Field, Message, RoleAccess, Segment, Template, Workflow, WorkflowRun } from "../src/models.ts";
import { callOut, isInside } from "../src/services/callOut.ts";
import type { Deps } from "../src/services/conversation.ts";
import { startOnTime } from "../src/services/schedule.ts";
import { runWorkflows } from "../src/services/workflowRuns.ts";
import { workflowStarters } from "../src/starters.ts";
import { useApp } from "./app.ts";
import { box, flow } from "./helpers.ts";

const app = useApp();
const { api, login, world, deps } = app;
const DAY = 24 * 60;
const later = (minutes: number): Deps => ({ ...deps, now: () => new Date(Date.now() + minutes * 60_000) });
const india = (text: string) => new Date(`${text}:00+05:30`);

let cookie = "", id = "", tab = "";
beforeEach(async () => { ({ cookie, id } = await login("Admin")); tab = `Tab ${Math.random()}`; });

const template = async (name = "hello") => String((await Template.create({ name, language: "en", category: "UTILITY", status: "Approved", content: { ...emptyTemplate(), body: "Hello {{1}}" } }))._id);
const onTime = (when: Partial<Schedule> = {}) => box("start", "trigger", { on: "time", when: { ...newSchedule(), ...when } });
const onCall = (names = ["phone"], party = "{{phone}}") => box("start", "trigger", { party, fields: names.map((name, i) => ({ id: `f${i}`, name, example: "" })) });
const HEADS = ["Name", "Phone", "Amount", "Due date", "Status"];
const where = (...all: [column: string, op: RuleOp, a?: string, b?: string][]) => all.map(([column, op, a = "", b = ""], i) => ({ id: `w${i}`, column, op, a, b }));
const read = (boxId: string, data: Partial<BoxData["read"]> = {}) => box(boxId, "read", { link: "x".repeat(30), tab, columns: HEADS, party: "{{Phone}}", ...data });
const send = (boxId: string, templateId: string, value = "{{Name}}") => box(boxId, "template", { templateId, values: { "body:1": value } });
const tell = (text: string, boxId = "tell") => box(boxId, "alert", { userIds: [id], text });

async function live(f: Flow, name = "Flow") {
  const made = (await api(cookie, "POST", "/api/workflows", { name })).body as WorkflowFull;
  const put = await api(cookie, "PUT", `/api/workflows/${made.id}`, { name, flow: f, version: made.version });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const on = await api(cookie, "POST", `/api/workflows/${made.id}/active`, { active: true });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  return { id: made.id, path: new URL(made.address!).pathname };
}
const call = (path: string, body: unknown) => api("", "POST", path, body);
const runs = async (query = "") => ((await api(cookie, "GET", `/api/workflows/runs${query}`)).body as RunPage).items;
const alerts = async () => (await Alert.find().sort({ text: 1 })).map((a) => a.text);
const tryOut = async (f: Flow, data = {}, as = cookie) => (await api(as, "POST", "/api/workflows/test", { flow: f, data })).body as { steps: RunStep[]; error: string | null };

test("the next start: every day, on some days, once a month, always Indian time", () => {
  const next = (when: Partial<Schedule>, after: string) => nextTime({ ...newSchedule(), at: "10:00", ...when }, india(after))?.toISOString() ?? null;
  const at = (text: string) => india(text).toISOString();
  assert.equal(next({}, "2026-12-26T09:59"), at("2026-12-26T10:00"));
  assert.equal(next({}, "2026-12-26T10:00"), at("2026-12-27T10:00"));
  // 1 am in India is still the day before in London.
  assert.equal(next({ at: "00:30" }, "2026-12-26T01:00"), at("2026-12-27T00:30"));
  assert.equal(next({ every: "week", days: [1, 3] }, "2026-12-26T12:00"), at("2026-12-28T10:00")); // Saturday, so Monday
  assert.equal(next({ every: "week", days: [6] }, "2026-12-26T12:00"), at("2027-01-02T10:00"));
  assert.equal(next({ every: "month", day: 5 }, "2026-12-26T12:00"), at("2027-01-05T10:00"));
  assert.equal(next({ every: "month", day: 31 }, "2027-01-31T12:00"), at("2027-02-28T10:00"));
  assert.equal(next({ every: "month", day: 30 }, "2027-01-30T12:00"), at("2027-02-28T10:00"));
  assert.equal(next({ every: "week", days: [] }, "2026-12-26T12:00"), null);
  assert.deepEqual([{}, { every: "week", days: [1, 3], at: "16:05" }, { every: "month", day: 5, at: "00:00" }, { every: "month", day: 31, at: "12:30" }].map((w) => scheduleText({ ...newSchedule(), ...w } as Schedule)),
    ["Every day at 10:00 am", "Every Mon, Wed at 4:05 pm", "On day 5 of every month at 12:00 am", "On the last day of every month at 12:30 pm"]);
});

test("when a wait ends", () => {
  const end = (data: Partial<BoxData["wait"]>, until = "") => endOfWait({ how: "for", amount: 2, unit: "days", until: "", at: "", ...data }, until, india("2026-12-26T16:20")).toISOString();
  const at = (text: string) => india(text).toISOString();
  assert.equal(end({}), at("2026-12-28T16:20"));
  assert.equal(end({ at: "10:00" }), at("2026-12-28T10:00"));
  assert.equal(end({ unit: "hours", at: "10:00" }), at("2026-12-26T18:20"));
  assert.equal(end({ how: "until", at: "10:00" }, "05/01/2027"), at("2027-01-05T10:00"));
  assert.equal(end({ how: "until" }, "5 Jan 2027, 4:30 pm"), at("2027-01-05T16:30"));
  assert.throws(() => end({ how: "until" }, "soon"), /"soon" is not a date/);
});

test("values are compared as numbers, dates, phone numbers or words", () => {
  const yes: [RuleOp, string, string, string?][] = [["equals", "PAID", "paid"], ["equals", "26/12/2026", "26 Dec 2026"], ["equals", "98000 00001", "919800000001"], ["equals", "+91 98000-00001", "9800000001"], ["equals", "₹1,200", "1200"],
    ["not", "", "Paid"], ["not", "-20", "20"], ["contains", "Part paid", "paid"], ["filled", "x", ""], ["empty", " ", ""], ["between", "35", "50", "20"], ["between", "26 Dec 2026", "01/12/2026", "31/12/2026"], ["atMost", "25/12/2026", "26 Dec 2026"], ["atLeast", "1,00,000", "50000"]];
  for (const [op, value, a, b = ""] of yes) assert.ok(fits({ op, a, b }, value), `${value} ${op} ${a}`);
  const no: [RuleOp, string, string, string?][] = [["equals", "", "Paid"], ["equals", "Part paid", "paid"], ["not", "paid", "Paid"], ["atMost", "", "5"], ["atMost", "soon", "26/12/2026"], ["atLeast", "26/12/2026", "5"], ["between", "60", "20", "50"], ["filled", " ", ""]];
  for (const [op, value, a, b = ""] of no) assert.ok(!fits({ op, a, b }, value), `${value} ${op} ${a}`);
});

test("rows of a sheet: headings become words, conditions choose, and mistakes are named", () => {
  assert.deepEqual(columnWords(["Name", "Due date", "", "नाम", "2nd", "Name"]), ["Name", "Due_date", "", "column4", "f2nd", "Name_6"]);
  const rows = [["Name ", "Due date", "Status"], ["Ravi", "26/12/2026", "Paid"], [], ["Asha", "26/12/2026"], ["Meera", "01/01/2027", "Open"]];
  assert.deepEqual(rowsThatFit(rows, "T", where(["name", "filled"], ["Status", "not", "Paid"], ["Due date", "atMost", "26 Dec 2026"])), [{ no: 4, words: { Name: "Asha", Due_date: "26/12/2026", Status: "" } }]);
  assert.equal(rowsThatFit(rows, "T", []).length, 3);
  assert.deepEqual(rowsThatFit([], "T", []), []);
  assert.throws(() => rowsThatFit(rows, "T", where(["Amount", "filled"])), /"T" has no column "Amount" in its first row/);
  assert.throws(() => rowsThatFit(rows, "T", where(["Due date", "atMost", "today"])), /"Due date" is compared with "today", which is not a number or a date/);
});

test("the checks of the new boxes", () => {
  const errors = (f: Flow) => validateFlow(f).filter((p) => p.level === "error" && !/Choose a template/.test(p.text)).map((p) => p.text).join(" | ");
  const after = (...boxes: Parameters<typeof flow>[0]) => flow([onCall(), ...boxes], `start>${boxes[0]!.id}`);
  assert.equal(errors(flow([onTime(), read("r"), send("t", ""), box("w", "wait")], "start>r", "r>t", "t>w")), "");
  assert.match(errors(flow([onTime({ at: "" }), read("r")], "start>r")), /time of the day/);
  assert.match(errors(flow([onTime({ every: "week", days: [] }), read("r")], "start>r")), /at least one day/);
  // Who gets the message must be known: from the start, or from the row.
  assert.match(errors(flow([onTime(), send("t", "")], "start>t")), /No party is known here.*Or send to another number/);
  assert.match(errors(flow([onTime(), read("r", { party: "" }), send("t", "")], "start>r", "r>t")), /No party is known/);
  assert.match(errors(flow([onTime(), read("r"), send("t", "")], "start>r", "r/none>t")), /No party is known/);
  assert.match(errors(flow([onCall(["a"], ""), send("t", "")], "start>t")), /which field has the party's number/);
  assert.equal(errors(flow([onCall(["a"], ""), read("r"), send("t", "")], "start>r", "r>t")), "");
  assert.match(errors(flow([onTime(), read("r"), read("s")], "start>r", "r>s")), /already starts a run for each row/);
  assert.equal(errors(flow([onTime(), read("r"), read("s", { take: "first", where: where(["Phone", "equals", "{{Phone}}"]) })], "start>r", "r>s")), "");

  assert.match(errors(after(box("r", "read"))), /Sheet link.*name of the sheet's tab.*Read the headings/);
  assert.match(errors(after(read("r", { take: "first" }))), /which row to find/);
  assert.match(errors(after(read("r", { where: where(["", "filled"], ["Amount", "atLeast"], ["Amount", "between", "5"]) }))), /Choose a column.*"Amount" is compared with.*"Amount" is compared with/);
  assert.match(errors(after(box("w", "wait", { amount: 0 }))), /how long to wait/);
  assert.match(errors(after(box("w", "wait", { how: "until" }))), /date to wait for/);
  assert.match(errors(flow([onCall(), box("w", "wait"), tell("x")], "start>w", "w>tell", "tell>w")), /never stop/);

  const c = (data: Partial<BoxData["call"]>) => errors(after(box("c", "call", { url: "https://api.example.com/x?p={{phone}}", ...data })));
  assert.equal(c({}), "");
  for (const url of ["", "http://api.example.com", "https://{{phone}}.example.com/x", "https://", "api.example.com"]) assert.match(c({ url }), /starts with https/, url);
  assert.match(c({ headers: [{ id: "h", name: "X Key", value: "" }], method: "POST", fields: [{ id: "f", name: "", value: "" }], keep: [{ id: "k", field: "", saveAs: "1x" }] }), /each header a name.*sent has no name.*has no field.*"1x" cannot be used/);
  const words = knownWords(flow([onTime(), read("r"), box("c", "call", { keep: [{ id: "k", field: "data.price", saveAs: "price" }] })]));
  assert.ok(["Name", "Due_date", "price"].every((w) => words.has(w)) && !words.has("message"));
});

test("by the clock: starts once at its time, moves on, and leaves out what is far too late", async () => {
  const w = await live(flow([onTime(), tell("Good morning")], "start>tell"), "Morning");
  const row = async () => ((await api(cookie, "GET", "/api/workflows")).body as WorkflowRow[])[0]!;
  const due = nextTime(newSchedule(), new Date())!;
  assert.deepEqual([(await row()).nextAt, (await row()).when!.at], [due.toISOString(), "10:00"]);
  const at = (minutes: number) => ({ now: () => new Date(due.getTime() + minutes * 60_000) });
  await startOnTime(at(-1));
  assert.equal(await WorkflowRun.countDocuments(), 0);
  await Promise.all([startOnTime(at(1)), startOnTime(at(1))]);
  await startOnTime(at(2));
  assert.equal(await WorkflowRun.countDocuments(), 1);
  assert.equal((await row()).nextAt, new Date(due.getTime() + DAY * 60_000).toISOString());
  await runWorkflows(deps);
  assert.deepEqual(await alerts(), ["Good morning"]);

  await startOnTime(at(DAY + 121));
  await runWorkflows(later(3 * DAY));
  assert.deepEqual((await runs()).filter((r) => r.status === "failed").map((r) => r.error), ["The server was not running at 10:00 am, so this start was left out"]);
  assert.equal((await alerts()).length, 1);

  assert.equal((await api(cookie, "POST", `/api/workflows/${w.id}/run`, { data: {} })).status, 201);
  await runWorkflows(deps);
  assert.equal((await alerts()).length, 2);
  await api(cookie, "POST", `/api/workflows/${w.id}/active`, { active: false });
  assert.equal((await row()).nextAt, null);
  await startOnTime(at(9 * DAY));
  assert.equal(await WorkflowRun.countDocuments(), 3);
});

test("a saved change of the time counts at once, and any other change keeps a start that is due", async () => {
  const f = flow([onTime(), tell("Hi")], "start>tell");
  const w = await live(f);
  const past = new Date(Date.now() - 1000);
  await Workflow.updateOne({ _id: w.id }, { nextAt: past });
  const save = async (change: Flow) => api(cookie, "PUT", `/api/workflows/${w.id}`, { name: "x", flow: change, version: (await Workflow.findById(w.id))!.version });
  assert.equal((await save({ ...f, boxes: [f.boxes[0]!, tell("Hello")] })).status, 200);
  assert.equal((await Workflow.findById(w.id))!.nextAt!.getTime(), past.getTime());
  await save({ ...f, boxes: [onTime({ at: "11:30" }), f.boxes[1]!] });
  assert.equal((await Workflow.findById(w.id))!.nextAt!.getTime(), nextTime({ ...newSchedule(), at: "11:30" }, new Date())!.getTime());
});

test("a payment reminder: each open row gets its message, and two days later only who still has not paid is told on", async () => {
  const today = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata" }).format(new Date());
  world.sheet = [HEADS, ["Ravi", "9800000001", "₹1,200", today, "Open"], ["Asha", "98000 00002", "500", today, "paid"], ["Meera", "+91 98000 00003", "900", today, ""], ["Kiran", "9800000004", "700", "01/01/2020", ""], ["Nobody", "", "10", today, ""]];
  const f = workflowStarters.reminder();
  const hello = await template();
  for (const b of f.boxes) {
    if (b.type === "read") Object.assign(b.data, { link: "x".repeat(30), tab });
    if (b.type === "template") Object.assign(b.data, { templateId: hello, values: { "body:1": "{{Name}}: {{Amount}}" } });
    if (b.type === "alert") b.data.userIds = [id];
    if (b.type === "wait") b.data.at = "";
  }
  await live(f, "Reminder");
  await Workflow.updateOne({}, { nextAt: new Date() });
  await startOnTime(deps);
  await runWorkflows(deps);
  assert.deepEqual(world.sent.map((s) => s.to.phone).sort(), ["919800000001", "919800000003"]);
  assert.equal((await Contact.findOne({ phone: "919800000001" }))!.name, "Ravi");

  const waiting = await runs("?status=waiting");
  assert.deepEqual(waiting.map((r) => r.steps.map((s) => s.title)), Array(3).fill(["3. Send template", "4. Wait"]));
  assert.ok(waiting.every((r) => !r.error && Math.abs(Date.parse(r.nextTryAt!) - Date.now() - 2 * DAY * 60_000) < 60_000));
  const [parent] = (await runs()).filter((r) => r.status === "done");
  assert.equal(parent!.steps[0]!.text, "3 rows fit, and each gets its own run");

  await runWorkflows(later(DAY));
  assert.equal(await Alert.countDocuments(), 0);
  world.sheet[1]![4] = "Paid";
  world.reads = 0;
  await runWorkflows(later(2 * DAY + 1));
  assert.deepEqual(await alerts(), [`Please call Meera on +91 98000 00003: 900 was due on ${today} and is still open.`]);
  assert.equal(world.reads, 1, "runs that go on together share one reading");
  assert.equal(await WorkflowRun.countDocuments({ status: "waiting" }), 0);
});

test("a sheet that cannot be read is tried again, and rows are never started twice", async () => {
  world.sheet = [HEADS, ["Ravi", "9800000001"], ["Asha", "9800000002"]];
  const w = await live(flow([onCall(["a"], ""), read("r"), tell("{{Name}}")], "start>r", "r>tell"));
  world.sheetDown = new Error("Google is down");
  await call(w.path, { a: "1" });
  await runWorkflows(deps);
  let [run] = await runs();
  assert.deepEqual([run!.status, run!.error], ["waiting", "Google is down"]);
  world.sheetDown = null;
  await runWorkflows(later(2));
  await runWorkflows(later(2));
  assert.deepEqual(await alerts(), ["Asha", "Ravi"]);

  // The server stopped after the rows had started, and a person tries again.
  await WorkflowRun.updateOne({ _id: run!.id }, { status: "failed", boxId: "r" });
  await api(cookie, "POST", `/api/workflows/runs/${run!.id}/retry`);
  await runWorkflows(later(2));
  [run] = (await runs()).filter((r) => r.id === run!.id);
  assert.deepEqual([run!.status, (await alerts()).length], ["done", 2]);
});

test("a start for each row sees what was written a moment ago", async () => {
  world.sheet = [HEADS, ["Ravi", "9800000001", "5", "", "Open"]];
  const w = await live(flow([onTime(), read("r", { where: where(["Status", "not", "Paid"]) }), tell("{{Name}}")], "start>r", "r>tell"));
  const go = () => api(cookie, "POST", `/api/workflows/${w.id}/run`, { data: {} });
  await go();
  await runWorkflows(deps);
  await runWorkflows(deps);
  world.sheet[1]![4] = "Paid";
  world.sheet = [...world.sheet];
  await go();
  await runWorkflows(later(0.1));
  await runWorkflows(later(0.1));
  assert.deepEqual([await alerts(), world.reads], [["Ravi"], 2]);
});

test("a run keeps its own party when the sheet names none, and stops with a reason when the row has no number", async () => {
  world.sheet = [HEADS, ["Ravi", "123"], ["Asha", ""]];
  const hello = await template();
  const own = await live(flow([onCall(), read("r", { party: "" }), send("t", hello)], "start>r", "r>t"), "Own");
  await call(own.path, { phone: "9800000009" });
  await runWorkflows(deps);
  await runWorkflows(deps);
  assert.deepEqual(world.sent.map((s) => s.to.phone), ["919800000009", "919800000009"]);
  const rows = await live(flow([onTime(), read("r"), send("t", hello)], "start>r", "r>t"), "Rows");
  await api(cookie, "POST", `/api/workflows/${rows.id}/run`, { data: {} });
  await runWorkflows(deps);
  await runWorkflows(deps);
  assert.deepEqual((await runs(`?workflow=${rows.id}&status=failed`)).map((r) => r.error).sort(), ['"123" is not a full phone number', "There was no number for the party"]);
});

test("runs that wait: the drawing changes, the workflow goes off, or a person stops them", async () => {
  const f = flow([onCall(["a"], ""), box("w", "wait"), tell("{{a}}")], "start>w", "w>tell");
  const w = await live(f);
  const save = async (change: Flow) => assert.equal((await api(cookie, "PUT", `/api/workflows/${w.id}`, { name: "x", flow: change, version: (await Workflow.findById(w.id))!.version })).status, 200);
  await call(w.path, { a: "1" });
  await runWorkflows(deps);
  await save(flow([onCall(["a"], ""), box("w", "wait"), tell("new", "other")], "start>w", "w>other"));
  await runWorkflows(later(DAY + 1));
  assert.deepEqual((await runs()).map((r) => r.error), ["The box where this run goes on was deleted"]);

  await save(f);
  await call(w.path, [{ a: "2" }, { a: "3" }, { a: "4" }]);
  await runWorkflows(deps);
  const [first] = await runs("?status=waiting");
  assert.equal((await api(cookie, "POST", `/api/workflows/runs/${first!.id}/stop`)).status, 200);
  assert.equal((await api(cookie, "POST", `/api/workflows/runs/${first!.id}/stop`)).status, 409);
  assert.deepEqual((await api(cookie, "POST", `/api/workflows/${w.id}/stop`)).body, { stopped: 2 });
  await runWorkflows(later(DAY + 1));
  assert.equal(await Alert.countDocuments(), 0);
  // "Try again" goes on after the wait.
  await api(cookie, "POST", `/api/workflows/runs/${first!.id}/retry`);
  await runWorkflows(deps);
  assert.equal((await alerts()).length, 1);
  // Only runs that have ended are deleted after 90 days.
  await call(w.path, { a: "5" });
  await runWorkflows(deps);
  assert.deepEqual([await WorkflowRun.countDocuments({ status: "waiting", endedAt: null }), await WorkflowRun.countDocuments({ status: { $ne: "waiting" }, endedAt: null })], [1, 0]);
});

test("another program is called, and its answer is used", async () => {
  const lines = ["start>c", "c>tell", "c/failed>no"];
  const c = (data: Partial<BoxData["call"]>) => box("c", "call", { url: "https://api.example.com/party?q={{q}}&key=k1", headers: [{ id: "h", name: "X-Key", value: "secret" }], keep: [{ id: "k", field: "data.price", saveAs: "price" }, { id: "l", field: "none", saveAs: "none" }], fields: [{ id: "f", name: "who", value: "{{q}}" }], ...data });
  const boxes = (data: Partial<BoxData["call"]> = {}) => flow([onCall(["q"], ""), c(data), tell("{{q}}: {{price}}{{none}}"), tell("No answer for {{q}}", "no")], ...lines);
  const get = await live(boxes(), "Get");
  world.answer = () => ({ status: 200, text: JSON.stringify({ data: { price: 120 } }) });
  await call(get.path, { q: "a&b c" });
  await runWorkflows(deps);
  assert.deepEqual(world.calls, [{ method: "GET", url: "https://api.example.com/party?q=a%26b%20c&key=k1", headers: { "X-Key": "secret" }, body: null }]);
  assert.deepEqual(await alerts(), ["a&b c: 120"]);
  assert.equal((await runs())[0]!.steps[0]!.text, 'price = 120, none = (empty). It answered: {"data":{"price":120}}');

  // Reading is tried again by itself. Sending is not, because it may have arrived.
  world.answer = () => ({ status: 503, text: "" });
  await call(get.path, { q: "x" });
  await runWorkflows(deps);
  assert.deepEqual((await runs("?status=waiting")).map((r) => r.error), ["It answered with error 503"]);
  for (const minutes of [2, 5, 10, 30]) await runWorkflows(later(minutes));
  assert.ok((await alerts()).includes("No answer for x"));

  const post = await live(boxes({ method: "POST" }), "Post");
  world.calls.length = 0;
  await call(post.path, { q: 'say "hi"' });
  await runWorkflows(deps);
  assert.deepEqual([world.calls.length, world.calls[0]!.method, world.calls[0]!.body], [1, "POST", '{"who":"say \\"hi\\""}']);
  assert.ok((await alerts()).includes('No answer for say "hi"'));
  const plain = await live(flow([onCall(["q"], ""), c({ method: "POST" })], "start>c"), "Plain");
  world.answer = () => { throw new Error("It could not be reached"); };
  await call(plain.path, { q: "x" });
  await runWorkflows(deps);
  assert.deepEqual((await runs(`?workflow=${plain.id}`)).map((r) => [r.status, r.error]), [["failed", "It could not be reached"]]);
});

test("a call follows redirects, keeps keys to the first site, and stays out of our own network", async () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.31.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::ffff:10.0.0.1", "fd00::1", "fe80::1"]) assert.ok(isInside(a), a);
  for (const a of ["8.8.8.8", "172.32.0.1", "142.250.1.1", "2607:f8b0::1", "::ffff:8.8.8.8"]) assert.ok(!isInside(a), a);
  const ask = (url: string) => ({ method: "GET", url, headers: {}, body: null });
  for (const url of ["http://example.com", "https://127.0.0.1/x", "https://2130706433/", "https://[::1]/", "https://db.internal/", "https://localhost/"]) await assert.rejects(callOut(ask(url)), /https|public web address/, url);

  const seen: [string, string, string | undefined, string][] = [];
  const answer: RequestListener = (req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; }).on("end", () => {
      seen.push([req.method!, req.headers.host!.split(":")[0]! + req.url, req.headers["x-key"] as string | undefined, body]);
      if (req.url === "/exec") res.writeHead(302, { location: `https://other.example.com:${port}/echo?a=1` }).end();
      else if (req.url === "/same") res.writeHead(307, { location: "/echo" }).end();
      else if (req.url === "/loop") res.writeHead(302, { location: "/loop" }).end();
      else if (req.url === "/inside") res.writeHead(302, { location: "https://10.0.0.1/" }).end();
      else if (req.url === "/long") res.end("x".repeat(1_100_000));
      else if (req.url === "/cut") { res.writeHead(200, { "content-length": "50" }); res.write("x"); res.destroy(); }
      else res.end("done");
    });
  };
  const server = http.createServer(answer).listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address() as AddressInfo;
  // Plain http to this computer in place of https to the internet.
  const net = { request: http.request as never, lookup: ((_host: string, o: { all?: boolean }, done: (e: null, a: unknown, family?: number) => void) => (o.all ? done(null, [{ address: "127.0.0.1", family: 4 }]) : done(null, "127.0.0.1", 4))) as never };
  const go = (path: string, method = "POST") => callOut({ method, url: `https://api.example.com:${port}${path}`, headers: { "X-Key": "k" }, body: method === "GET" ? null : '{"a":"é"}' }, net);
  try {
    assert.deepEqual(await go("/exec"), { status: 200, text: "done" });
    assert.deepEqual(await go("/same"), { status: 200, text: "done" });
    assert.deepEqual(seen, [["POST", "api.example.com/exec", "k", '{"a":"é"}'], ["GET", "other.example.com/echo?a=1", undefined, ""], ["POST", "api.example.com/same", "k", '{"a":"é"}'], ["POST", "api.example.com/echo", "k", '{"a":"é"}']]);
    await assert.rejects(go("/loop", "GET"), /kept sending us/);
    await assert.rejects(go("/inside", "GET"), /public web address/);
    await assert.rejects(go("/long", "GET"), /too long/);
    await assert.rejects(go("/cut", "GET"), /could not be reached/);
  } finally { server.closeAllConnections(); server.close(); }
  await assert.rejects(callOut(ask(`https://api.example.com:${port}/`), net), /could not be reached/);
});

test("a test run reads and waits for nothing, and people who may only look reach nothing with it", async () => {
  world.sheet = [HEADS, ["Ravi", "9800000001", "5", "", "Open"], ["Asha", "9800000002", "6", "", "Open"]];
  const hello = await template();
  const f = flow([onTime(), read("r"), box("w", "wait"), box("g", "call", { url: "https://api.example.com/a?key=k1", keep: [{ id: "k", field: "answer", saveAs: "said" }] }), box("p", "call", { method: "POST", url: "https://api.example.com/b?key=k1", fields: [{ id: "f", name: "x", value: "{{said}}" }] }), send("t", hello)],
    "start>r", "r>w", "w>g", "g>p", "p>t");
  world.answer = () => ({ status: 200, text: "yes" });
  const { steps, error } = await tryOut(f);
  assert.equal(error, null);
  assert.match(steps[0]!.text, /^2 rows fit, and each would get its own run\. This test goes on with row 2: Name = Ravi, Phone = 9800000001/);
  assert.match(steps[1]!.text, /^Would wait\. Until: \d/);
  assert.deepEqual(steps.slice(2).map((s) => s.text), ["said = yes. It answered: yes", 'Would call api.example.com/b with {"x":"yes"}', "Would send hello to +919800000001"]);
  assert.deepEqual([steps.at(-1)!.message, world.calls.length, await WorkflowRun.countDocuments(), world.sent.length], ["Hello Ravi", 1, 0, 0]);

  const w = await live(f);
  await RoleAccess.create({ _id: "MIS", access: { ...DEFAULT_ACCESS.MIS, workflows: "see" } });
  const mis = await login("MIS");
  assert.match((await tryOut(f, {}, mis.cookie)).error!, /Only people who may change workflows/);
  world.calls.length = 0;
  await tryOut(flow([onTime(), f.boxes[3]!], "start>g"), {}, mis.cookie);
  assert.equal(world.calls.length, 0);
  const seen = JSON.stringify((await api(mis.cookie, "GET", `/api/workflows/${w.id}`)).body);
  assert.ok(!seen.includes("k1") && seen.includes("https://api.example.com/a"));
  assert.equal((await api(mis.cookie, "POST", `/api/workflows/${w.id}/stop`)).status, 403);
});

test("the payment reminder starter only needs a sheet, a template and somebody to tell", async () => {
  const made = (await api(cookie, "POST", "/api/workflows", { name: "Reminder", start: "reminder" })).body as WorkflowFull;
  assert.deepEqual(validateFlow(made.flow).map((p) => p.text).sort(), ["Choose a template.", "Choose who gets the alert.", "Paste the Google Sheet link.", "Paste the Google Sheet link.", "Write the name of the sheet's tab.", "Write the name of the sheet's tab."]);
});

const segment = async (name = "Yes, please", rules: object[] = [{ field: "city", op: "is", value: "Surat" }]) => String((await Segment.create({ name, filter: { match: "all", rules } }))._id);
const party = (no: number, more = {}) => Contact.create({ phone: `9198000000${String(no).padStart(2, "0")}`, name: `Party ${no}`, city: "Surat", ...more });
const people = (segmentId: string, data: Partial<BoxData["people"]> = {}) => box("p", "people", { segmentId, ...data });

test("choosing parties: the checks", () => {
  const segments = [{ id: "a".repeat(24), name: "Yes" }];
  const errors = (f: Flow) => validateFlow(f, [], [], segments).filter((p) => p.level === "error" && !/Choose a template/.test(p.text)).map((p) => p.text).join(" | ");
  const p = (data: Partial<BoxData["people"]> = {}) => people(segments[0]!.id, data);
  assert.equal(errors(flow([onTime(), p(), send("t", "")], "start>p", "p>t")), "");
  assert.match(errors(flow([onTime(), p(), send("t", "")], "start>p", "p/none>t")), /No party is known here/);
  assert.match(errors(flow([onTime(), p(), read("r")], "start>p", "p>r")), /already starts a run for each row or party. Take one row here/);
  assert.match(errors(flow([onTime(), read("r"), p()], "start>r", "r>p")), /already starts a run for each row or party. Remove this box/);
  assert.match(errors(flow([onTime(), p({ segmentId: "" })], "start>p")), /Choose a segment/);
  assert.match(errors(flow([onTime(), p({ segmentId: "b".repeat(24) })], "start>p")), /no longer exists/);
  for (const max of [0, 1.5, 2001]) assert.match(errors(flow([onTime(), p({ max })], "start>p")), /how many parties/);
  for (const gap of [-1, 61]) assert.match(errors(flow([onTime(), p({ gap })], "start>p")), /left alone/);
});

test("every party of a segment gets their own run, a few at a time and never twice in the gap", async () => {
  await Promise.all([party(1), party(2), party(3), party(4, { optedOut: true }), party(5, { city: "Mumbai" })]);
  const f = flow([onTime(), people(await segment(), { max: 2, gap: 6 }), send("t", await template(), "{{name}}"), box("s", "save", { field: "salesAgent", value: "Told" }), tell("Nobody left", "none")], "start>p", "p>t", "t>s", "p/none>none");
  const w = await live(f);
  const start = async (minutes: number) => {
    await WorkflowRun.create({ workflowId: w.id, data: {}, vars: {}, nextTryAt: new Date(0), at: new Date(Date.now() + minutes * 60_000) });
    await runWorkflows(later(minutes));
  };
  const names = () => world.sent.map((s) => (s.content as { template: { components: { parameters: { text: string }[] }[] } }).template.components[0]!.parameters[0]!.text);
  await start(0);
  assert.deepEqual(names().sort(), ["Party 1", "Party 2"]);
  await start(1);
  assert.deepEqual(names().sort(), ["Party 1", "Party 2", "Party 3"]);
  await start(2);
  assert.deepEqual([world.sent.length, await alerts()], [3, ["Nobody left"]]);
  assert.deepEqual((await Contact.find({ salesAgent: "Told" })).map((c) => c.name).sort(), ["Party 1", "Party 2", "Party 3"]);
  // A week later they may hear again.
  await start(7 * DAY);
  assert.equal(world.sent.length, 5);
  const first = (await WorkflowRun.findOne({ from: null }).sort({ _id: 1 }))!;
  assert.match(JSON.stringify(first.steps), /2 parties, each with a run of their own/);
});

test("a party whose message did not go out is taken again, one who still waits is not, and a retry starts nobody twice", async () => {
  await Promise.all([party(1), party(2)]);
  const f = flow([onTime(), people(await segment(), { gap: 6 }), send("t", await template(), "{{name}}"), tell("Not sent to {{name}}")], "start>p", "p>t", "t/failed>tell");
  const w = await live(f);
  const start = async (minutes = 0) => { const run = await WorkflowRun.create({ workflowId: w.id, data: {}, vars: {}, nextTryAt: new Date(0) }); await runWorkflows(later(minutes)); return run; };
  const run = await start();
  assert.equal(await WorkflowRun.countDocuments({ from: run._id }), 2);
  await WorkflowRun.updateOne({ _id: run._id }, { status: "waiting", boxId: "p", nextTryAt: new Date(0) });
  await runWorkflows(deps);
  assert.deepEqual([await WorkflowRun.countDocuments({ from: run._id }), world.sent.length], [2, 2]);

  // One run waits far longer than the gap, one failed before anything was sent.
  const [one, two] = await WorkflowRun.find({ from: run._id }).sort({ contactId: 1 });
  await Message.deleteMany({});
  await WorkflowRun.updateOne({ _id: one!._id }, { status: "waiting", at: new Date(0), nextTryAt: new Date(Date.now() + 99 * DAY * 60_000) });
  await WorkflowRun.updateOne({ _id: two!._id }, { status: "failed" });
  const next = await start();
  assert.deepEqual((await WorkflowRun.find({ from: next._id })).map((r) => String(r.contactId)), [String(two!.contactId)]);
});

test("a test run goes on with the first party, and only for whoever may change workflows", async () => {
  await Promise.all([party(1), party(2)]);
  const f = flow([onTime(), people(await segment()), send("t", await template(), "{{name}}"), tell("Nobody")], "start>p", "p>t", "p/none>tell");
  const { steps, error } = await tryOut(f);
  assert.deepEqual([error, steps.map((s) => s.text), steps[1]?.message], [null, ["2 parties fit, and each would get their own run. This test goes on with Party 1", "Would send hello to Party 1"], "Hello Party 1"]);
  assert.deepEqual([world.sent.length, await WorkflowRun.countDocuments()], [0, 0]);
  await Contact.deleteMany({});
  assert.deepEqual((await tryOut(f)).steps.map((s) => s.text), ["Nobody fits now", "Would alert 1 person: Nobody"]);
  await RoleAccess.create({ _id: "MIS", access: { ...DEFAULT_ACCESS.MIS, workflows: "see" } });
  assert.match((await tryOut(f, {}, (await login("MIS")).cookie)).error!, /Only people who may change workflows/);
});

test("a segment that a live workflow needs cannot be deleted, and names are enough to draw", async () => {
  const s = await segment("Permission: yes");
  const w = await live(flow([onTime(), people(s), tell("x")], "start>p", "p>tell"), "Weekly");
  const gone = await api(cookie, "DELETE", `/api/contacts/segments/${s}`);
  assert.deepEqual([gone.status, /"Weekly" still needs/.test(gone.body.error)], [409, true]);
  assert.deepEqual((await api(cookie, "GET", "/api/workflows/segments")).body, [{ id: s, name: "Permission: yes" }]);
  await api(cookie, "POST", `/api/workflows/${w.id}/active`, { active: false });
  assert.equal((await api(cookie, "DELETE", `/api/contacts/segments/${s}`)).status, 200);
  assert.equal((await api(cookie, "POST", `/api/workflows/${w.id}/active`, { active: true })).status, 422);
});

test("a template with a picture goes out with its own sample when the box has no other", async () => {
  const picture = (await app.upload(cookie, "a.png", "image/png")).body.id;
  const content = { ...emptyTemplate(), header: { ...emptyTemplate().header, kind: "image" as const }, body: "Look" };
  const t = await Template.create({ name: "look", language: "en", category: "UTILITY", status: "Approved", content });
  const f = flow([onCall(), box("t", "template", { templateId: String(t._id) })], "start>t");
  const made = (await api(cookie, "POST", "/api/workflows", { name: "Look" })).body as WorkflowFull;
  await api(cookie, "PUT", `/api/workflows/${made.id}`, { name: "Look", flow: f, version: made.version });
  assert.equal((await api(cookie, "POST", `/api/workflows/${made.id}/active`, { active: true })).status, 422);
  await Template.updateOne({ _id: t._id }, { fileId: picture });
  assert.equal((await api(cookie, "POST", `/api/workflows/${made.id}/active`, { active: true })).status, 200);
  await call(new URL(made.address!).pathname, { phone: "9800000001" });
  await runWorkflows(deps);
  assert.deepEqual([world.uploads.length, world.sent.length], [1, 1]);
});

test("what a box saves in a date or number field is kept in the form that segments compare", async () => {
  await Field.create([{ key: "toldOn", label: "Told on", kind: "date" }, { key: "times", label: "Times", kind: "number" }]);
  await Promise.all([party(1), party(2, { custom: { toldOn: "2020-01-01" } })]);
  const s = await segment("Not told lately", [{ field: "custom.toldOn", op: "notWithin", value: "5" }]);
  const save = (boxId: string, field: string, value: string) => box(boxId, "save", { field, value });
  const w = await live(flow([onTime(), people(s, { gap: 0 }), save("a", "toldOn", "{{date}}"), save("b", "times", "1,200"), save("c", "city", "{{date}}")], "start>p", "p>a", "a>b", "b>c"));
  const start = async () => { const run = await WorkflowRun.create({ workflowId: w.id, data: {}, vars: {}, nextTryAt: new Date(0) }); await runWorkflows(deps); return WorkflowRun.countDocuments({ from: run._id }); };
  assert.equal(await start(), 2);
  const c = (await Contact.findOne({ name: "Party 1" }))!;
  assert.match(c.custom.get("toldOn")!, /^\d{4}-\d\d-\d\d$/);
  assert.equal(c.custom.get("times"), "1200");
  assert.equal(await start(), 0);
});
