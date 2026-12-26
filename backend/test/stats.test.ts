import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import type { BotStats, Overview } from "../../shared/api.ts";
import { Bot, Contact, Message } from "../src/models.ts";
import { midnight } from "../src/services/days.ts";
import { useApp } from "./app.ts";
import { box, flow, start } from "./helpers.ts";

const { api, login } = useApp();
const HOUR = 3600_000;
const today = () => new Date(Date.now() + 5.5 * HOUR).toISOString().slice(0, 10);

test("midnight is that of India", () => {
  assert.equal(midnight().toISOString().slice(11), "18:30:00.000Z");
  assert.ok(Date.now() - midnight().getTime() < 24 * HOUR);
  assert.equal(midnight(2).getTime(), midnight().getTime() - 48 * HOUR);
});

test("overview: new contacts by Indian day, each person's own only, and what campaigns reached", async () => {
  const [admin, sales, crm] = [await login("Admin"), await login("Sales"), await login("CRM")];
  const made = (phone: string, createdAt: Date, assignedTo?: string) => Contact.create({ phone, name: phone, assignedTo, createdAt });
  await made("1", new Date(), sales.id);
  await made("2", new Date(midnight().getTime() - 1));
  await made("3", midnight());
  await made("4", new Date(midnight(6).getTime() - 1));
  const campaignId = new mongoose.Types.ObjectId();
  for (const status of ["read", "delivered", "sent", "failed"] as const) await Message.create({ contactId: new mongoose.Types.ObjectId(), campaignId, direction: "out", kind: "template", text: "x", status, at: new Date() });

  const { contacts, campaigns } = (await api(admin.cookie, "GET", "/api/home/overview?days=7")).body as Overview;
  assert.equal(contacts!.total, 4);
  assert.equal(contacts!.days.length, 7);
  assert.deepEqual(contacts!.days.map((d) => d.count), [0, 0, 0, 0, 0, 1, 2]);
  assert.equal(contacts!.days.at(-1)!.day, today());
  assert.deepEqual(campaigns, { count: 1, sent: 3, delivered: 2, read: 1 });

  const own = (await api(sales.cookie, "GET", "/api/home/overview?days=7")).body as Overview;
  assert.deepEqual([own.contacts!.total, own.contacts!.days.at(-1)!.count], [1, 1]);
  assert.equal(((await api(crm.cookie, "GET", "/api/home/overview")).body as Overview).campaigns, null);
  assert.equal((await api(admin.cookie, "GET", "/api/home/overview?days=0")).status, 400);
  assert.equal((await api("", "GET", "/api/home/overview")).status, 401);
});

test("bot analytics: replies, parties and failures by bot, and the buttons tapped", async () => {
  const [admin, crm] = [await login("Admin"), await login("CRM")];
  const bot = (name: string) => Bot.create({ name, active: name === "Busy", flow: flow([start("hi"), box("m", "message", { text: "Hello" })], "start/row:r1>m"), updatedBy: admin.id });
  const [busy, idle] = [await bot("Busy"), await bot("Idle")];
  const [a, b, gone] = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  const out = (contactId: mongoose.Types.ObjectId, botId: mongoose.Types.ObjectId | null, status: "sent" | "failed" = "sent", at = new Date()) => Message.create({ contactId, botId, direction: "out", kind: "text", text: "x", status, at });
  await out(a, busy._id); await out(a, busy._id); await out(b, busy._id, "failed"); await out(b, gone);
  await out(a, busy._id, "sent", new Date(midnight(6).getTime() - 1));
  await out(a, null);
  for (const contactId of [a, a, b]) await Message.create({ contactId, direction: "in", kind: "button", text: "Visit", status: "received", at: new Date() });

  const s = (await api(admin.cookie, "GET", "/api/bots/analytics?days=7")).body as BotStats;
  assert.deepEqual([s.replies, s.people, s.failed], [3, 2, 1]);
  assert.deepEqual([s.days.length, s.days.at(-1)], [7, { day: today(), count: 3 }]);
  assert.deepEqual(s.bots, [
    { id: String(busy._id), name: "Busy", active: true, replies: 2, people: 2, failed: 1 },
    { id: String(gone), name: "Deleted bot", active: null, replies: 1, people: 1, failed: 0 },
    { id: String(idle._id), name: "Idle", active: false, replies: 0, people: 0, failed: 0 },
  ]);
  assert.deepEqual(s.taps, [{ text: "Visit", count: 3, people: 2 }]);
  assert.equal((await api(crm.cookie, "GET", "/api/bots/analytics")).status, 403);
});
