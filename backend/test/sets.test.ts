/** A ready set from a file: fields, segments, templates, bots and workflows that know each other by name. */
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { AddedSet } from "../../shared/api.ts";
import { DEFAULT_ACCESS } from "../../shared/access.ts";
import { newSchedule } from "../../shared/schedule.ts";
import { emptyTemplate } from "../../shared/template.ts";
import { Activity, Bot, Field, RoleAccess, Segment, Template, Workflow } from "../src/models.ts";
import { useApp } from "./app.ts";
import { box, flow, start } from "./helpers.ts";

const { api, login } = useApp();
let cookie = "", id = "";
beforeEach(async () => { ({ cookie, id } = await login("Admin")); });

const template = (name: string) => ({ name, language: "en", category: "MARKETING", content: { ...emptyTemplate(), body: "Hello {{1}}", samples: { "body:1": "Ravi" } } });
const weekly = () => flow([
  box("start", "trigger", { on: "time", when: newSchedule() }), box("who", "people", { segmentId: "Said yes", max: 50 }), box("send", "template", { templateId: "week_1", values: { "body:1": "{{greeting}}" } }),
  box("tell", "alert", { userIds: [], text: "Nobody left" }),
], "start>who", "who>send", "who/none>tell");
const set = (more = {}) => ({
  bsmSet: 1, name: "Come back",
  fields: [{ label: "Permission", kind: "text" }, { label: "Greeting", kind: "text" }],
  segments: [{ name: "Said yes", filter: { match: "all", rules: [{ field: "custom.permission", op: "is", value: "Yes" }] } }],
  templates: [template("week_1"), template("week_2")],
  bots: [{ name: "Answers", flow: flow([start("Yes please"), box("a", "alert", { userIds: [], text: "{{name}} wants more" })], "start/row:r1>a") }],
  workflows: [{ name: "Weekly", flow: weekly() }], ...more,
});
const add = (body: unknown, as = cookie) => api(as, "POST", "/api/sets", body);

test("a set brings everything along, puts IDs in place of names, and switches nothing on", async () => {
  const { status, body } = await add(set());
  assert.equal(status, 201, JSON.stringify(body));
  assert.deepEqual(body satisfies AddedSet, { name: "Come back", kept: 0, added: { fields: ["Permission", "Greeting"], segments: ["Said yes"], templates: ["week_1", "week_2"], bots: ["Answers"], workflows: ["Weekly"] } });
  const [segment, t, w, b] = [(await Segment.findOne())!, (await Template.findOne({ name: "week_1" }))!, (await Workflow.findOne())!, (await Bot.findOne({ name: "Answers" }))!];
  const data = (boxId: string) => w.flow.boxes.find((x) => x.id === boxId)!.data as Record<string, unknown>;
  assert.deepEqual([data("who").segmentId, data("send").templateId, data("tell").userIds], [String(segment._id), String(t._id), [id]]);
  assert.deepEqual([w.active, b.active, t.status, (b.flow.boxes[1]!.data as { userIds: string[] }).userIds], [false, false, "Draft", [id]]);
  assert.match((await Activity.findOne().sort({ _id: -1 }))!.text, /Added the set "Come back"/);
  // Only Meta's yes is missing.
  await Template.updateMany({}, { status: "Approved" });
  assert.equal((await api(cookie, "POST", `/api/workflows/${w._id}/active`, { active: true })).status, 200);
});

test("the list names the templates of a workflow in the order of its boxes", async () => {
  const two = flow([box("start", "trigger", { on: "time", when: newSchedule() }), box("one", "template", { templateId: "week_1" }), box("two", "template", { templateId: "week_2" })], "start>one", "one>two");
  await add(set({ workflows: [{ name: "Weekly", flow: two }] }));
  assert.deepEqual((await api(cookie, "GET", "/api/workflows")).body[0].templates, ["week_1", "week_2"]);
});

test("adding a set again keeps what is there, and brings back only what is gone", async () => {
  await add(set());
  await Template.updateOne({ name: "week_1" }, { "content.body": "Changed" });
  await Workflow.deleteMany({});
  const { body } = await add(set());
  assert.deepEqual([body.kept, body.added], [6, { fields: [], segments: [], templates: [], bots: [], workflows: ["Weekly"] }]);
  const t = (await Template.findOne({ name: "week_1" }))!;
  assert.deepEqual([t.content.body, (await Workflow.findOne())!.flow.boxes.some((b) => b.type === "template" && b.data.templateId === String(t._id))], ["Changed", true]);
});

test("a set with a mistake adds nothing at all", async () => {
  const bots = await Bot.countDocuments();
  const refused: [object, number, RegExp][] = [
    [{ bsmSet: 2 }, 400, /not a set for this app/],
    [{ templates: [template("week_2")] }, 422, /"Weekly" uses the template "week_1", which is neither in the file nor in the app/],
    [{ segments: [] }, 422, /"Weekly" uses the segment "Said yes"/],
    [{ fields: [] }, 422, /The segment "Said yes" does not work.*no longer exists/],
    [{ fields: [{ label: "City", kind: "text" }] }, 409, /"City" is there already/],
    [{ workflows: [{ name: "Weekly", flow: flow([start("x")]) }] }, 422, /The drawing "Weekly" in this file cannot be read/],
    [{ workflows: [{ name: "Weekly", flow: { boxes: [{ type: "nothing", data: {} }], lines: [] } }] }, 422, /cannot be read/],
  ];
  for (const [change, status, text] of refused) {
    const got = await add(set(change));
    assert.deepEqual([got.status, text.test(got.body.error)], [status, true], JSON.stringify(got.body));
  }
  assert.deepEqual(await Promise.all([Field.countDocuments(), Segment.countDocuments(), Template.countDocuments(), Workflow.countDocuments(), Bot.countDocuments()]), [0, 0, 0, 0, bots]);
});

test("a role needs the right to change each part of the set", async () => {
  await RoleAccess.create({ _id: "MIS", access: { ...DEFAULT_ACCESS.MIS, templates: "see" } });
  const mis = await login("MIS");
  assert.equal((await add(set(), mis.cookie)).status, 403);
  assert.equal((await add({ bsmSet: 1, name: "Fields", fields: [{ label: "Permission", kind: "text" }] }, mis.cookie)).status, 201);
  assert.equal((await add(set(), (await login("Sales")).cookie)).status, 403);
  assert.equal((await add(set(), "")).status, 401);
});
