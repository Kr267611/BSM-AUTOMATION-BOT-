import assert from "node:assert/strict";
import { test } from "node:test";
import { validateFlow } from "../../shared/flow.ts";
import { testStep } from "../src/engine/testPhone.ts";
import { complaintFlow, welcomeFlow } from "../src/starters.ts";
import { box, flow, start } from "./helpers.ts";

test("the test phone shows replies and what would have happened, and changes nothing real", async () => {
  const f = flow([start("complaint"),
    box("q", "question", { text: "Area?", options: [{ id: "a", label: "Office" }] }),
    box("n", "counter", { name: "complaints", prefix: "C-", digits: 3, saveAs: "no" }),
    box("s", "save", { to: "contact", field: "city", value: "Surat" }),
    box("r", "sheet", { link: "x".repeat(30), tab: "Taps", columns: [{ id: "1", header: "No", value: "{{no}}" }] }),
    box("m", "message", { text: "{{no}} for {{name}} of {{city}}" })],
    "start/row:r1>q", "q/opt:a>n", "n>s", "s>r", "r>m");

  const silent = await testStep({ flow: f, state: null, contact: { name: "Test party" }, input: { kind: "text", text: "hello" }, firstOfDay: true });
  assert.equal(silent.state, null);
  assert.match(silent.events[0]!.text, /stays silent/);

  const one = await testStep({ flow: f, state: null, contact: { name: "Test party" }, input: { kind: "text", text: "Complaint" }, firstOfDay: true });
  assert.deepEqual(one.events, [{ kind: "bot", text: "Area?", options: [{ id: "q:q:a", label: "Office" }] }]);

  const two = await testStep({ flow: f, state: one.state, contact: one.contact, input: { kind: "button", text: "Office", replyId: "q:q:a" }, firstOfDay: false });
  assert.equal(two.state, null);
  assert.equal(two.contact.city, "Surat");
  assert.deepEqual(two.events.map((e) => e.kind), ["note", "note", "bot", "note"]);
  assert.match(two.events[1]!.text, /row to "Taps": No = C-001/);
  assert.equal(two.events[2]!.text, "C-001 for Test party of Surat");
});

test("the complaint desk runs on the test phone and registers nothing", async () => {
  const f = complaintFlow("0".repeat(24));
  assert.deepEqual(validateFlow(f).filter((p) => p.level === "error"), []);
  let at = await testStep({ flow: f, state: null, contact: { name: "Test party" }, input: { kind: "text", text: "I have a complaint" }, firstOfDay: true });
  for (const say of ["Weaving", "R-14", "Mechanical", "It stops", "Yes"]) at = await testStep({ flow: f, state: at.state, contact: at.contact, input: { kind: "text", text: say }, firstOfDay: false });
  const { state, events } = await testStep({ flow: f, state: at.state, contact: at.contact, input: { kind: "media", text: "", link: "(the photo)" }, firstOfDay: false });
  assert.equal(state, null);
  assert.equal(events[0]!.text, "Would register complaint C-0001: Area = Weaving, Machine number = R-14, Kind of problem = Mechanical, What is wrong = It stops, Photo = (the photo)");
  assert.match(events[1]!.text, /Your complaint number is C-0001/);
});

test("the welcome desk greets, asks and hands over, whatever the party chooses", async () => {
  const f = welcomeFlow("0".repeat(24));
  assert.deepEqual(validateFlow(f), []);
  const chat = async (...said: string[]) => {
    let at = await testStep({ flow: f, state: null, contact: { name: "Test party" }, input: { kind: "text", text: said[0]! }, firstOfDay: false });
    const events = [...at.events];
    for (const text of said.slice(1)) { at = await testStep({ flow: f, state: at.state, contact: at.contact, input: { kind: "text", text }, firstOfDay: false }); events.push(...at.events); }
    return { state: at.state, all: events.map((e) => e.text).join("\n") };
  };
  for (const [said, answers] of [
    [["Hi", "New job work", "Printing", "Rayon, 5000 metres"], /How can we help[^]*Which work[^]*Which fabric[^]*we have noted it[^]*New job work from Test party: Printing. Rayon, 5000 metres/],
    [["Namaste!", "My running order", "L-204"], /lot number[^]*Thank you\. Our team[^]*running order: L-204/],
    [["hello sir", "Complaint", "Shade is not right"], /what went wrong[^]*complaint C-0001[^]*Your complaint number is C-0001/],
    [["MENU", "Talk to your team"], /Of course/],
    [["Hi", "What is the rate?", "Tell me the rate"], /Of course/],
  ] as [string[], RegExp][]) {
    const { state, all } = await chat(...said);
    assert.equal(state, null, said.join(" > "));
    assert.match(all, answers);
  }
  assert.doesNotMatch((await chat("kal hi bhejo")).all, /How can we help/);
});
