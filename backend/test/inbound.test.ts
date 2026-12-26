import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { parseWebhook, verifySignature } from "../src/whatsapp/inbound.ts";

const PHONE = "919800000001";
/** Meta's envelope around messages or statuses. */
const meta = (value: object, phoneNumberId = "111") => ({
  object: "whatsapp_business_account",
  entry: [{ id: "waba", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "91", phone_number_id: phoneNumberId }, ...value } }] }],
});
const from = (message: object, contact: object = { wa_id: PHONE, user_id: "IN.abc", profile: { name: "Ravi" } }) =>
  meta({ contacts: [contact], messages: [{ from: PHONE, id: "wamid.1", timestamp: "1766664000", ...message }] });
const only = (raw: unknown) => { const r = parseWebhook(raw); assert.equal(r.understood, true); assert.equal(r.events.length, 1); return r.events[0]!; };

test("text message", () => {
  assert.deepEqual(only(from({ type: "text", text: { body: "Hello" } })), {
    type: "message", id: "wamid.1", phone: PHONE, waUserId: "IN.abc", name: "Ravi", at: new Date(1766664000_000), said: { kind: "text", text: "Hello" }, replyTo: null, file: null,
  });
});

test("button taps: template button, reply button, list row", () => {
  const said = (m: object) => { const e = only(from(m)); assert.equal(e.type, "message"); return e.type === "message" && e.said; };
  assert.deepEqual(said({ type: "button", button: { text: "Call owner", payload: "Call owner" } }), { kind: "button", text: "Call owner", replyId: "Call owner" });
  assert.deepEqual(said({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "q:a:b", title: "Yes" } } }), { kind: "button", text: "Yes", replyId: "q:a:b" });
  assert.deepEqual(said({ type: "interactive", interactive: { type: "list_reply", list_reply: { id: "q:a:c", title: "Office" } } }), { kind: "button", text: "Office", replyId: "q:a:c" });
  assert.deepEqual(said({ type: "image", image: { id: "m1", caption: "broken" } }), { kind: "media", text: "broken" });
  assert.deepEqual(said({ type: "audio", audio: { id: "m1" } }), { kind: "media", text: "" });
});

test("a photo carries its file, and an answer says which message it is about", () => {
  const e = only(from({ type: "image", image: { id: "m1", mime_type: "image/jpeg" }, context: { id: "wamid.ours" } }));
  assert.ok(e.type === "message");
  assert.deepEqual([e.file, e.replyTo], [{ waId: "m1", mime: "image/jpeg", name: "" }, "wamid.ours"]);
});

test("reactions and WhatsApp's own notices are not messages to answer", () => {
  assert.deepEqual(parseWebhook(from({ type: "reaction", reaction: { emoji: "👍" } })), { understood: true, events: [] });
  assert.deepEqual(parseWebhook(from({ type: "system", system: { type: "user_changed_number" } })), { understood: true, events: [] });
});

test("a party whose phone number WhatsApp leaves out", () => {
  const e = only(meta({ contacts: [{ user_id: "IN.xyz", profile: { name: "Asha" } }], messages: [{ from_user_id: "IN.xyz", id: "w2", timestamp: "1766664000", type: "text", text: { body: "Hi" } }] }));
  assert.ok(e.type === "message");
  assert.deepEqual([e.phone, e.waUserId, e.name], [null, "IN.xyz", "Asha"]);
});

test("delivery updates", () => {
  const e = parseWebhook(meta({ statuses: [
    { id: "w1", status: "read", timestamp: "1", recipient_id: PHONE },
    { id: "w2", status: "failed", timestamp: "1", errors: [{ code: 131047, title: "Re-engagement message", error_data: { details: "More than 24 hours have passed" } }] },
    { id: "w3", status: "something_new", timestamp: "1" }] })).events;
  assert.deepEqual(e, [
    { type: "status", id: "w1", status: "read", error: null, billing: null },
    { type: "status", id: "w2", status: "failed", error: "Re-engagement message: More than 24 hours have passed (131047)", billing: null },
  ]);
});

test("what WhatsApp charges for: only the kind of price it calls regular", () => {
  const billing = (pricing: object) => { const e = only(meta({ statuses: [{ id: "w1", status: "delivered", timestamp: "1", pricing }] })); return e.type === "status" && e.billing; };
  assert.deepEqual(billing({ billable: true, category: "marketing", type: "regular" }), { kind: "marketing", charged: true });
  assert.deepEqual(billing({ category: "service", type: "free_customer_service" }), { kind: "service", charged: false });
  assert.deepEqual(billing({ billable: false, category: "utility" }), { kind: "utility", charged: false });
});

test("Meta's format inside a wrapper is found; anything else is reported as not understood", () => {
  const inner = from({ type: "text", text: { body: "Hello" } });
  assert.equal(parseWebhook({ event: "incoming", payload: inner }).events.length, 1);
  assert.equal(parseWebhook({ data: JSON.stringify(inner) }).events.length, 1);
  for (const odd of [{ mobile: PHONE, text: "hi" }, null, "x", [], { entry: "no" }, { entry: [null] }]) {
    assert.deepEqual(parseWebhook(odd), { understood: false, events: [] });
  }
});

test("another number's messages are skipped", () => {
  assert.deepEqual(parseWebhook(from({ type: "text", text: { body: "Hello" } }), "222"), { understood: true, events: [] });
  assert.equal(parseWebhook(from({ type: "text", text: { body: "Hello" } }), "111").events.length, 1);
});

test("a broken message does not hide the good ones beside it", () => {
  const raw = meta({ contacts: [], messages: [{ type: "text" }, { from: PHONE, id: "w9", timestamp: "1766664000", type: "text", text: { body: "ok" } }] });
  assert.equal(parseWebhook(raw).events.length, 1);
});

test("signature", () => {
  const body = Buffer.from('{"a":"नमस्ते"}');
  const good = "sha256=" + createHmac("sha256", "secret").update(body).digest("hex");
  assert.equal(verifySignature("secret", body, good), true);
  assert.equal(verifySignature("other", body, good), false);
  assert.equal(verifySignature("secret", body, undefined), false);
  assert.equal(verifySignature("secret", body, "sha256=é"), false);
  assert.equal(verifySignature("", body, "sha256=" + createHmac("sha256", "").update(body).digest("hex")), false);
});
