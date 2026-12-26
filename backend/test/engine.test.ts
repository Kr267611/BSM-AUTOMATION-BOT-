import assert from "node:assert/strict";
import { test } from "node:test";
import { newBoxData, type Flow } from "../../shared/flow.ts";
import { normalise } from "../../shared/words.ts";
import { matchStart } from "../src/engine/match.ts";
import { pickNext } from "../src/engine/pick.ts";
import { isAnswer, notHere, resumeFlow, startFlow, type Out, type Ports, type Said, type State } from "../src/engine/run.ts";
import { box, flow, start } from "./helpers.ts";

function fakePorts(fields: Record<string, string> = {}) {
  const log = { sent: [] as Out[], rows: [] as unknown[], alerts: [] as unknown[], handover: [] as unknown[], complaints: [] as unknown[], fields };
  const counters: Record<string, number> = {};
  const ports: Ports = {
    fields: () => log.fields,
    now: () => new Date("2026-12-25T20:00:00Z"), // 26 Dec, 1:30 am in India
    send: async (o) => { log.sent.push(o); },
    saveContact: async (field, value) => { log.fields[field] = value; },
    nextNumber: async (name) => (counters[name] = (counters[name] ?? 0) + 1),
    addSheetRow: async (r) => { log.rows.push(r); },
    alert: async (a) => { log.alerts.push(a); },
    handover: async (u) => { log.handover.push(u); },
    addComplaint: async (c) => { log.complaints.push(c); return `C-${log.complaints.length}`; },
    sendTemplate: notHere,
  };
  return { ports, log, texts: () => log.sent.map((s) => s.text) };
}
const text = (t: string): Said => ({ kind: "text", text: t });
const tap = (t: string, replyId?: string): Said => ({ kind: "button", text: t, replyId });
const words = (f: Flow, t: string, firstOfDay = false) => matchStart(f, t, { firstOfDay });

test("texts are compared without case, punctuation or extra spaces", () => {
  assert.equal(normalise("  Visit our   mill! "), normalise("visit our mill"));
  assert.equal(normalise("👍"), "👍");
  assert.notEqual(normalise("नमस्ते"), normalise("नमस्त"));
});

test("start words: exact, contains, first message of the day", () => {
  const exact = flow([start("Visit our mill", "Call owner")]);
  assert.deepEqual(words(exact, "call OWNER"), { output: "row:r2", strength: "exact" });
  assert.equal(words(exact, "please call owner"), null);

  const has = flow([box("start", "start", { match: "contains", rows: [{ id: "a", words: ["hi", "नमस्ते", "price list"] }] })]);
  assert.equal(words(has, "this is"), null);
  assert.equal(words(has, "Hi sir")?.strength, "contains");
  assert.equal(words(has, "नमस्ते जी")?.output, "row:a");
  assert.equal(words(has, "send price list pls")?.output, "row:a");
  assert.equal(words(has, "price of list"), null);
  assert.equal(words(has, ""), null);

  const first = flow([box("start", "start", { match: "firstOfDay" })]);
  assert.deepEqual(words(first, "anything", true), { output: "next", strength: "firstOfDay" });
  assert.equal(words(first, "anything", false), null);
});

test("each start row leads to its own reply", async () => {
  const buttons = ["Visit our mill", "Call sales agent", "Call owner", "Call CRM", "Not interested"];
  const f = flow([start(...buttons), ...buttons.map((b, i) => box(`m${i + 1}`, "message", { text: `Reply: ${b}` }))],
    ...buttons.map((_, i) => `start/row:r${i + 1}>m${i + 1}`));
  for (const b of buttons) {
    const { ports, texts } = fakePorts();
    assert.equal(await startFlow(f, words(f, b)!.output, b, ports), null);
    assert.deepEqual(texts(), [`Reply: ${b}`]);
  }
});

const ask = (extra = {}) => flow([
  start("complaint"),
  box("q", "question", { text: "Area, {{name}}?", options: [{ id: "a", label: "Office" }, { id: "b", label: "Plant" }], saveAs: "area", ...extra }),
  box("m", "message", { text: "Noted: {{area}}{{nothing}}" }),
  box("none", "message", { text: "Someone will call you" }),
], "start/row:r1>q", "q/opt:a>m", "q/opt:b>m", "q/noMatch>none", "q/noInput>none");

async function asked(f: Flow) {
  const p = fakePorts({ name: "Ravi" });
  const state = await startFlow(f, "row:r1", "complaint", p.ports);
  assert.ok(state);
  return { ...p, state };
}

test("a question is answered by tapping, typing the label, or typing its number", async () => {
  const f = ask();
  const first = await asked(f);
  assert.deepEqual(first.log.sent, [{ text: "Area, Ravi?", options: [{ id: "q:q:a", label: "Office" }, { id: "q:q:b", label: "Plant" }] }]);
  for (const input of [tap("Plant", "q:q:b"), text("plant"), text("2")]) {
    const { ports, texts, state } = await asked(f);
    assert.equal(await resumeFlow(f, state, input, ports), null);
    assert.deepEqual(texts().slice(1), ["Noted: Plant"]);
  }
});

test("a wrong answer repeats the options twice, then takes the wrong-answer line", async () => {
  const f = ask();
  const { ports, log, texts, state } = await asked(f);
  let s: State | null = state;
  s = await resumeFlow(f, s!, text("what?"), ports);
  assert.equal(log.sent[1]!.options?.length, 2);
  s = await resumeFlow(f, s!, { kind: "media", text: "" }, ports);
  assert.ok(s);
  assert.equal(await resumeFlow(f, s, text("??"), ports), null);
  assert.equal(texts().length, 4);
  assert.equal(texts()[3], "Someone will call you");
});

test("a button of an older question is not an answer, even with the same label", async () => {
  const f = ask();
  const { state } = await asked(f);
  assert.equal(isAnswer(f, state, tap("Office", "q:older:a")), false);
  assert.equal(isAnswer(f, state, tap("Office", "q:q:a")), true);
  assert.equal(isAnswer(f, state, tap("Office", "Office")), true); // a template button carries its own text as ID
});

test("an open question keeps whatever the party types", async () => {
  const f = flow([start("hi"), box("q", "question", { text: "Your city?", answer: "text", saveAs: "town" }), box("m", "message", { text: "{{town}}!" })],
    "start/row:r1>q", "q>m");
  const { ports, texts, state } = await asked(f);
  const still = await resumeFlow(f, state, { kind: "media", text: "" }, ports);
  assert.ok(still, "a photo is not a text answer");
  assert.equal(await resumeFlow(f, still, text("  Surat "), ports), null);
  assert.equal(texts().at(-1), "Surat!");
});

test("no reply takes its line, or ends the bot", async () => {
  const f = ask({ waitMinutes: 10 });
  const { ports, texts, state } = await asked(f);
  assert.equal(state.waitMinutes, 10);
  assert.equal(await resumeFlow(f, state, { kind: "noInput" }, ports), null);
  assert.equal(texts().at(-1), "Someone will call you");
});

test("check rules: equals, contains, between, empty, else", async () => {
  const f = flow([start("go"),
    box("c", "check", { value: "{{x}}", rules: [
      { id: "e", op: "empty", a: "", b: "" }, { id: "q", op: "equals", a: "Hot", b: "" },
      { id: "h", op: "contains", a: "loom", b: "" }, { id: "n", op: "between", a: "0", b: "-20" }] }),
    ...["e", "q", "h", "n", "else"].map((id) => box(`m-${id}`, "message", { text: id }))],
    "start/row:r1>c", "c/rule:e>m-e", "c/rule:q>m-q", "c/rule:h>m-h", "c/rule:n>m-n", "c/else>m-else");
  const run = async (x: string) => { const p = fakePorts({ x }); await startFlow(f, "row:r1", "go", p.ports); return p.texts()[0]; };
  assert.equal(await run(""), "e");
  assert.equal(await run("hot"), "q");
  assert.equal(await run("power loom 7"), "h");
  assert.equal(await run("-20"), "n");
  assert.equal(await run("-21"), "else");
  assert.equal(await run("blooming"), "else");
});

test("counter, save, sheet row, alert and hand-over", async () => {
  const f = flow([start("go"),
    box("n", "counter", { name: "complaints", prefix: "C-", digits: 4, saveAs: "no" }),
    box("s", "save", { to: "contact", field: "engagement", value: "Stop" }),
    box("v", "save", { to: "bot", field: "note", value: "{{no}} on {{date}} {{time}}" }),
    box("r", "sheet", { link: "https://docs.google.com/spreadsheets/d/1234567890123456789012345/edit", tab: " Taps ", columns: [{ id: "1", header: " No ", value: "{{no}}" }, { id: "2", header: "Said", value: "{{message}}" }] }),
    box("a", "alert", { userIds: ["u1"], text: "{{note}}" }),
    box("h", "handover", { userId: "u2" }),
    box("never", "message", { text: "never" })],
    "start/row:r1>n", "n>s", "s>v", "v>r", "r>a", "a>h", "h>never");
  const { ports, log } = fakePorts();
  assert.equal(await startFlow(f, "row:r1", "GO", ports), null);
  assert.equal(log.fields.engagement, "Stop");
  assert.deepEqual(log.rows, [{ spreadsheetId: "1234567890123456789012345", tab: "Taps", cells: [{ header: "No", value: "C-0001" }, { header: "Said", value: "GO" }] }]);
  assert.deepEqual(log.alerts, [{ userIds: ["u1"], text: "C-0001 on 26 Dec 2026 1:30 am" }]);
  assert.deepEqual(log.handover, ["u2"]);
  assert.deepEqual(log.sent, []);
});

test("go to jumps, and a loop is cut off", async () => {
  const f = flow([start("go"), box("m", "message", { text: "x" }), box("g", "goto", { boxId: "m" })], "start/row:r1>m", "m>g");
  const { ports, log } = fakePorts();
  assert.equal(await startFlow(f, "row:r1", "go", ports), null);
  assert.ok(log.sent.length > 1 && log.sent.length <= 50);
});

test("a question that was deleted while a party was in it ends quietly", async () => {
  const { ports, state } = await asked(ask());
  assert.equal(await resumeFlow(flow([start("complaint")]), state, text("Plant"), ports), null);
});

test("which bot answers", async () => {
  const contains = { id: "contains", flow: flow([box("start", "start", { match: "contains", rows: [{ id: "a", words: ["owner"] }] })]) };
  const exact = { id: "exact", flow: flow([start("Call owner")]) };
  const first = { id: "first", flow: flow([box("start", "start", { match: "firstOfDay" })]) };
  const bots = [first, contains, exact];
  const ctx = { firstOfDay: true, handedOver: false };
  assert.deepEqual(pickNext(bots, null, text("call owner"), ctx), { kind: "start", botId: "exact", output: "row:r1" });
  assert.deepEqual(pickNext(bots, null, text("the owner"), ctx), { kind: "start", botId: "contains", output: "row:a" });
  assert.deepEqual(pickNext(bots, null, text("hello"), ctx), { kind: "start", botId: "first", output: "next" });
  assert.deepEqual(pickNext(bots, null, text("hello"), { ...ctx, firstOfDay: false }), { kind: "none" });
  // Handed over to a person: only exact words still get the bot.
  assert.deepEqual(pickNext(bots, null, text("the owner"), { ...ctx, handedOver: true }), { kind: "none" });
  assert.equal(pickNext(bots, null, tap("Call owner"), { ...ctx, handedOver: true }).kind, "start");
  // In the middle of a question.
  const f = ask();
  const { state } = await asked(f);
  const all = [...bots, { id: "ask", flow: f }];
  const current = { botId: "ask", state };
  assert.deepEqual(pickNext(all, current, text("Plant"), ctx), { kind: "resume" });
  assert.deepEqual(pickNext(all, current, text("the owner"), ctx), { kind: "resume" });
  assert.deepEqual(pickNext(all, current, tap("Call owner"), ctx), { kind: "start", botId: "exact", output: "row:r1" });
  // The bot was switched off meanwhile.
  assert.deepEqual(pickNext(bots, current, text("Plant"), { ...ctx, firstOfDay: false }), { kind: "none" });
});

test("only a photo answers a photo question, and the complaint box writes it all down", async () => {
  const f = flow([start("complaint"),
    box("p", "question", { text: "Send a photo", answer: "photo", saveAs: "photo", maxRetries: 1 }),
    box("c", "complaint", { ...newBoxData("complaint"), issue: "From {{name}}", photo: "{{photo}}", saveAs: "no" }), box("m", "message", { text: "Number {{no}}" }), box("n", "message", { text: "Fine without" })],
    "start/row:r1>p", "p/next>c", "p/noMatch>n", "c>m");
  const { ports, log, texts } = fakePorts({ name: "Asha" });
  const asked = await startFlow(f, words(f, "complaint")!.output, "complaint", ports);
  const again = await resumeFlow(f, asked!, text("here it is"), ports);
  assert.deepEqual(texts(), ["Send a photo", "Please send a photo."]);
  assert.equal(await resumeFlow(f, again!, { kind: "media", text: "", link: "https://app/files/1" }, ports), null);
  assert.deepEqual(log.complaints, [{ area: "", machineNo: "", category: "", issue: "From Asha", photo: "https://app/files/1", prefix: "C-", digits: 4 }]);
  assert.equal(texts().at(-1), "Number C-1");

  const other = fakePorts();
  const second = await startFlow(f, words(f, "complaint")!.output, "complaint", other.ports);
  const third = await resumeFlow(f, second!, text("no"), other.ports);
  await resumeFlow(f, third!, text("no"), other.ports);
  assert.equal(other.texts().at(-1), "Fine without");
});
