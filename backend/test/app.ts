import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach } from "node:test";
import bcrypt from "bcryptjs";
import { createApp } from "../src/app.ts";
import type { Out } from "../src/engine/run.ts";
import { readEnv } from "../src/env.ts";
import { User, type Role } from "../src/models.ts";
import type { Answer, CallRequest } from "../src/services/callOut.ts";
import type { Deps } from "../src/services/conversation.ts";
import { lockWith } from "../src/services/lock.ts";
import type { Account, MetaTemplate, Upload } from "../src/whatsapp/account.ts";
import type { Content, Recipient } from "../src/whatsapp/sender.ts";
import { useDatabase } from "./db.ts";

export const env = readEnv({
  MONGO_URI: "x", JWT_SECRET: "s".repeat(40), META_APP_SECRET: "app-secret", META_VERIFY_TOKEN: "verify-me", META_PHONE_NUMBER_ID: "111",
  COMBOT_WEBHOOK_SECRET: "c".repeat(30), ADMIN_EMAIL: "Boss@example.com", ADMIN_PASSWORD: "first-password", CONNECTIONS_KEY: "k".repeat(30),
});

/** WhatsApp, Google and other programs as the tests see them. `refuse` decides per send whether it fails. */
function fakeWorld() {
  let count = 0;
  const world = {
    sent: [] as { to: Recipient; content: Content; id: string }[], uploads: [] as Upload[], submitted: [] as { id: string | null; template: Parameters<Account["submit"]>[1] }[],
    theirs: [] as MetaTemplate[], refuse: (_to: Recipient): Error | null => null,
    /** The rows of every tab, how often they were read, and what goes wrong. */
    sheet: [] as string[][], reads: 0, sheetDown: null as Error | null,
    calls: [] as CallRequest[], answer: (): Answer => ({ status: 200, text: "{}" }),
    texts: () => world.sent.map((s) => (s.content as Out).text),
    clear() { world.sent.length = world.uploads.length = world.submitted.length = world.theirs.length = world.calls.length = world.reads = 0; world.refuse = () => null; world.sheet = []; world.sheetDown = null; },
  };
  const account: Account = {
    hasTemplates: true,
    templates: async () => world.theirs,
    submit: async (id, template) => { world.submitted.push({ id, template }); return { id: id ?? `t${++count}`, status: "PENDING" }; },
    removeTemplate: async () => {},
    sample: async (file) => { world.uploads.push(file); return "handle"; },
    upload: async (file) => { world.uploads.push(file); return `media${++count}`; },
    download: async () => ({ data: Buffer.from("photo"), mime: "image/jpeg" }),
    health: async () => ({ phone: "+91 98000 00000", name: "Test", quality: "GREEN", status: "CONNECTED", limit: "1K" }),
  };
  const deps: Deps = {
    now: () => new Date(), phoneNumberId: "111", siteUrl: "https://bot.example.com", account, appSecret: env.META_APP_SECRET, lock: lockWith(env.CONNECTIONS_KEY), sheetsEmail: "robot@example.com",
    sheets: { headers: async () => ["Date", "Phone"], append: async () => {}, rows: async () => { world.reads++; if (world.sheetDown) throw world.sheetDown; return world.sheet; } },
    callOut: async (call) => { world.calls.push(call); return world.answer(); },
    sender: { ready: true, send: async (to, content) => { const no = world.refuse(to); if (no) throw no; const id = `out${++count}`; world.sent.push({ to, content, id }); return { id }; } },
  };
  return { world, deps };
}

/** The whole server on a free port, with an empty database for each test. */
export function useApp() {
  useDatabase();
  const { world, deps } = fakeWorld();
  let server: Server;
  const app = { base: "", world, deps, api, login, upload };
  before(async () => {
    server = createApp({ env, deps }).listen(0);
    await new Promise((r) => server.once("listening", r));
    app.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => { server.closeAllConnections(); server.close(); });
  beforeEach(() => world.clear());

  async function api(cookie: string, method: string, path: string, body?: unknown) {
    const res = await fetch(app.base + path, { method, headers: { cookie, ...(body === undefined ? {} : { "content-type": "application/json" }) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text, cookie: res.headers.getSetCookie()[0]?.split(";")[0] ?? "", headers: res.headers };
  }
  async function login(role: Role, email = `${role.toLowerCase()}@example.com`) {
    const user = await User.create({ name: role, email, role, passwordHash: hash });
    const res = await api("", "POST", "/api/login", { email, password: "password-123" });
    assert.equal(res.status, 200);
    return { cookie: res.cookie, id: String(user._id) };
  }
  async function upload(cookie: string, name: string, type: string, data = "data") {
    const res = await fetch(`${app.base}/api/uploads?name=${encodeURIComponent(name)}`, { method: "POST", headers: { cookie, "content-type": type }, body: data });
    return { status: res.status, body: await res.json() as { id: string } };
  }
  return app;
}
const hash = bcrypt.hashSync("password-123", 4);
