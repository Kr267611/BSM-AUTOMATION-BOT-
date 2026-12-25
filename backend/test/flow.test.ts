import assert from "node:assert/strict";
import { test } from "node:test";
import { outputsOf, sheetIdFrom, validateFlow, type Flow } from "../../shared/flow.ts";
import { box, flow, start } from "./helpers.ts";

const errors = (f: Flow) => validateFlow(f).filter((p) => p.level === "error").map((p) => p.text);
const warnings = (f: Flow) => validateFlow(f).filter((p) => p.level === "warning").map((p) => p.text);
/** start -> the box under test */
const after = (b: ReturnType<typeof box>, ...more: string[]) => flow([start("hi"), b], `start/row:r1>${b.id}`, ...more);

test("a small complete bot has no problems", () => {
  const f = flow(
    [start("complaint"), box("q", "question", { text: "Which area?", options: [{ id: "a", label: "Office" }, { id: "b", label: "Plant" }], saveAs: "area" }),
      box("m", "message", { text: "Thanks {{name}}, noted for {{area}}." })],
    "start/row:r1>q", "q/opt:a>m", "q/opt:b>m");
  assert.deepEqual(validateFlow(f), []);
});

test("the start box needs words, and each row needs a line", () => {
  assert.match(errors(flow([start()]))[0]!, /at least one word or button/);
  assert.match(errors(flow([start("hi")]))[0]!, /"hi" is not connected/);
  assert.match(errors(flow([box("start", "start", { rows: [{ id: "r1", words: [] }] })]))[0]!, /empty/);
  assert.match(errors(flow([]))[0]!, /start box/);
});

test("the same word twice in one start box is an error, whatever its case", () => {
  const f = flow([start("Hello", "hello!"), box("m", "message", { text: "x" })], "start/row:r1>m", "start/row:r2>m");
  assert.match(errors(f)[0]!, /"hello!" is there twice/);
});

test("text must be filled in, short enough, and without [[blanks]]", () => {
  assert.match(errors(after(box("m", "message", { text: "  " })))[0]!, /Write the message/);
  assert.match(errors(after(box("m", "message", { text: "Visit us at [[mill address]]" })))[0]!, /\[\[mill address\]\]/);
  assert.match(errors(after(box("m", "message", { text: "x".repeat(4097) })))[0]!, /4096/);
  assert.match(errors(after(box("m", "message", { text: "Hi {{name" })))[0]!, /unfinished/);
});

test("question options follow WhatsApp's limits", () => {
  const q = (labels: string[]) => after(
    box("q", "question", { text: "Pick", options: labels.map((label, i) => ({ id: `o${i}`, label })) }),
    ...labels.map((_, i) => `q/opt:o${i}>start`));
  const check = (labels: string[], re: RegExp) => assert.ok(errors(q(labels)).some((e) => re.test(e)), errors(q(labels)).join("; "));
  check([], /at least one option/);
  check(["x".repeat(21)], /20 characters/);
  check(["a", "b", "c", "x".repeat(25)], /24 characters/);
  check(Array.from({ length: 11 }, (_, i) => `o${i}`), /10 options/);
  check(["Yes", "yes"], /twice/);
  check(["Yes", " "], /empty/);
  const long = after(box("q", "question", { text: "x".repeat(1025), options: [{ id: "a", label: "A" }] }));
  assert.ok(errors(long).some((e) => /1024/.test(e)));
});

test("an option without a line is an error", () => {
  assert.match(errors(after(box("q", "question", { text: "Pick", options: [{ id: "a", label: "Yes" }] })))[0]!, /"Yes" is not connected/);
});

test("boxes that point nowhere are errors", () => {
  assert.match(errors(after(box("g", "goto", { boxId: "gone" })))[0]!, /Choose the box/);
  assert.match(errors(after(box("s", "sheet", { link: "", tab: "Taps", columns: [{ id: "c", header: "Name", value: "{{name}}" }] })))[0]!, /Sheet link/);
  assert.match(errors(after(box("s", "sheet", { link: "a".repeat(44), tab: "Taps", columns: [] })))[0]!, /at least one column/);
  assert.match(errors(after(box("a", "alert", { userIds: [], text: "x" })))[0]!, /Choose who/);
  assert.match(errors(after(box("v", "save", { to: "bot", field: "my field", value: "x" })))[0]!, /letters, numbers/);
  assert.match(errors(after(box("v", "save", { to: "contact", field: "phone", value: "x" })))[0]!, /phone number cannot/);
  assert.match(errors(after(box("v", "save", { to: "contact", field: "engagement", value: "Lukewarm" })))[0]!, /Hot, Warm, Cold or Stop/);
});

test("a loop that never waits for the party is an error; one with a question is fine", () => {
  const bad = after(box("m", "message", { text: "x" }), "m>g");
  bad.boxes.push(box("g", "goto", { boxId: "m" }));
  assert.ok(errors(bad).some((e) => /never stop/.test(e)));
  const good = after(box("q", "question", { text: "Again?", options: [{ id: "a", label: "Yes" }] }), "q/opt:a>g");
  good.boxes.push(box("g", "goto", { boxId: "q" }));
  assert.deepEqual(errors(good), []);
});

test("an unconnected box and an unknown {{word}} are warnings", () => {
  const f = after(box("m", "message", { text: "Hi {{nmae}}" }));
  f.boxes.push(box("lost", "message", { text: "x" }));
  assert.deepEqual(errors(f), []);
  assert.ok(warnings(f).some((w) => /never runs/.test(w)));
  assert.ok(warnings(f).some((w) => /\{\{nmae\}\}/.test(w)));
});

test("a box reached only through Go to counts as connected", () => {
  const f = after(box("g", "goto", { boxId: "m" }));
  f.boxes.push(box("m", "message", { text: "x" }));
  assert.deepEqual(validateFlow(f), []);
});

test("outputs depend on the box", () => {
  assert.deepEqual(outputsOf(start("a", "b")).map((o) => o.id), ["row:r1", "row:r2"]);
  assert.deepEqual(outputsOf(box("s", "start", { match: "firstOfDay" })).map((o) => o.id), ["next"]);
  assert.deepEqual(outputsOf(box("q", "question", { options: [{ id: "a", label: "A" }], waitMinutes: 5 })).map((o) => o.id), ["opt:a", "noMatch", "noInput"]);
  assert.deepEqual(outputsOf(box("q", "question", { answer: "text", waitMinutes: null })).map((o) => o.id), ["next"]);
  assert.deepEqual(outputsOf(box("c", "check", { rules: [{ id: "x", op: "equals", a: "1", b: "" }] })).map((o) => o.id), ["rule:x", "else"]);
  assert.deepEqual(outputsOf(box("g", "goto")), []);
  assert.deepEqual(outputsOf(box("h", "handover")), []);
});

test("the sheet ID comes out of a pasted link", () => {
  const id = "1AbCdEfGhIjKlMnOpQrStUvWxYz_0123456789-abcde";
  assert.equal(sheetIdFrom(`https://docs.google.com/spreadsheets/d/${id}/edit#gid=0`), id);
  assert.equal(sheetIdFrom(` ${id} `), id);
  assert.equal(sheetIdFrom("https://example.com/x"), null);
});
