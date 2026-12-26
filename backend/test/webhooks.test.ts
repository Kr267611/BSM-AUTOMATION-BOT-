import assert from "node:assert/strict";
import { test } from "node:test";
import type { Out } from "../src/engine/run.ts";
import { Bot, Message, WebhookLog } from "../src/models.ts";
import type { Deps } from "../src/services/conversation.ts";
import { processCall, retryCalls } from "../src/services/webhooks.ts";
import { useDatabase } from "./db.ts";
import { box, flow, start } from "./helpers.ts";

useDatabase();

const call = (text: string, id = "w1") => ({ entry: [{ changes: [{ value: { contacts: [], messages: [{ from: "919800000001", id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] });
const sent: string[] = [];
const deps: Deps = { now: () => new Date(), sender: { ready: true, send: async (_to, out) => { sent.push((out as Out).text); return { id: `o${sent.length}` }; } } };
const bot = () => Bot.create({ name: "Hi", active: true, flow: flow([start("hi"), box("m", "message", { text: "Hello" })], "start/row:r1>m") });
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000);

test("a stored call that the server did not finish is picked up again, and answered once", async () => {
  await bot();
  sent.length = 0;
  const log = await WebhookLog.create({ source: "meta", raw: call("hi"), at: minutesAgo(5) });
  await retryCalls(deps);
  await retryCalls(deps);
  assert.deepEqual(sent, ["Hello"]);
  assert.equal((await WebhookLog.findById(log._id))!.status, "done");
});

test("a call that has just come in is left to its own run", async () => {
  await WebhookLog.create({ source: "meta", raw: call("hi") });
  await retryCalls(deps);
  assert.equal(await Message.countDocuments(), 0);
});

test("a call in an unknown format is kept and marked", async () => {
  const log = await WebhookLog.create({ source: "combot", raw: { mobile: "x", msg: "hi" } });
  await processCall(String(log._id), deps);
  const after = (await WebhookLog.findById(log._id))!;
  assert.equal(after.status, "notUnderstood");
  assert.deepEqual(after.raw, { mobile: "x", msg: "hi" });
});

test("a call that keeps failing is given up after 5 tries, with the reason", async () => {
  const broken = { ...deps, now: () => { throw new Error("boom"); } };
  const log = await WebhookLog.create({ source: "meta", raw: call("hi"), at: minutesAgo(5) });
  for (let i = 0; i < 7; i++) await retryCalls(broken);
  const after = (await WebhookLog.findById(log._id))!;
  assert.deepEqual([after.status, after.tries, after.error], ["failed", 5, "boom"]);
});
