import assert from "node:assert/strict";
import { test } from "node:test";
import { metaSender, noSender } from "../src/whatsapp/sender.ts";

function stub(status: number, reply: unknown) {
  const calls: { url: string; auth: string; body: any }[] = [];
  const fetchFn = (async (url: any, init: any) => {
    calls.push({ url: String(url), auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(reply), { status });
  }) as typeof fetch;
  return { calls, sender: metaSender({ token: "T", phoneNumberId: "111", version: "v26.0", fetchFn }) };
}
const ok = { messages: [{ id: "wamid.out" }] };
const to = { phone: "919800000001", waUserId: "IN.abc" };
const options = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `q:b:${i}`, label: `Option ${i}` }));

test("plain text goes to the phone number", async () => {
  const { calls, sender } = stub(200, ok);
  assert.deepEqual(await sender.send(to, { text: "Hi" }), { id: "wamid.out" });
  assert.equal(calls[0]!.url, "https://graph.facebook.com/v26.0/111/messages");
  assert.equal(calls[0]!.auth, "Bearer T");
  assert.deepEqual(calls[0]!.body, { messaging_product: "whatsapp", recipient_type: "individual", to: to.phone, type: "text", text: { body: "Hi", preview_url: true } });
});

test("without a phone number it goes to the WhatsApp user ID", async () => {
  const { calls, sender } = stub(200, ok);
  await sender.send({ phone: null, waUserId: "IN.abc" }, { text: "Hi" });
  assert.equal(calls[0]!.body.recipient, "IN.abc");
  assert.equal("to" in calls[0]!.body, false);
});

test("up to three options are buttons, more are a list", async () => {
  const { calls, sender } = stub(200, ok);
  await sender.send(to, { text: "Pick", options: options(3) });
  await sender.send(to, { text: "Pick", options: options(4) });
  assert.equal(calls[0]!.body.type, "interactive");
  assert.equal(calls[0]!.body.interactive.type, "button");
  assert.deepEqual(calls[0]!.body.interactive.body, { text: "Pick" });
  assert.deepEqual(calls[0]!.body.interactive.action.buttons[0], { type: "reply", reply: { id: "q:b:0", title: "Option 0" } });
  assert.equal(calls[1]!.body.interactive.type, "list");
  assert.deepEqual(calls[1]!.body.interactive.action, { button: "Choose", sections: [{ rows: options(4).map((o) => ({ id: o.id, title: o.label })) }] });
});

test("text made too long by its {{words}} is cut to WhatsApp's limit", async () => {
  const { calls, sender } = stub(200, ok);
  await sender.send(to, { text: "x".repeat(5000) });
  await sender.send(to, { text: "x".repeat(5000), options: options(2) });
  assert.equal(calls[0]!.body.text.body.length, 4096);
  assert.equal(calls[1]!.body.interactive.body.text.length, 1024);
});

test("Meta's reason is passed on, without the token", async () => {
  const { sender } = stub(400, { error: { message: "(#131047) Re-engagement message", code: 131047, error_data: { details: "24 hours have passed" } } });
  await assert.rejects(sender.send(to, { text: "Hi" }), (e: Error) => /24 hours have passed/.test(e.message) && !/Bearer/.test(e.message));
});

test("with no connection set up, sending says so", async () => {
  assert.equal(noSender.ready, false);
  await assert.rejects(noSender.send(to, { text: "Hi" }), /not set up/);
});
