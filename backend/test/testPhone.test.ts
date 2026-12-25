import assert from "node:assert/strict";
import { test } from "node:test";
import { testStep } from "../src/engine/testPhone.ts";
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
