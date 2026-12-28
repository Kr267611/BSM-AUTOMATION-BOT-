import { timingSafeEqual } from "node:crypto";
import express, { Router, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import type { Env } from "../env.ts";
import { wordsFrom } from "../engine/incoming.ts";
import { WebhookLog, Workflow } from "../models.ts";
import type { Deps } from "../services/conversation.ts";
import { addRuns } from "../services/runs.ts";
import { processCall } from "../services/webhooks.ts";
import { verifySignature } from "../whatsapp/inbound.ts";

const MAX_SETS = 500;

export function webhookRoutes(env: Env, deps: Deps) {
  const router = Router();
  // The bytes as they came: Meta's signature is over them.
  router.use(express.raw({ type: () => true, limit: "2mb" }));

  /** Answers as soon as the call is stored; the work happens after. */
  async function accept(source: "meta" | "combot", raw: unknown, res: Response) {
    const log = await WebhookLog.create({ source, raw });
    res.sendStatus(200);
    processCall(String(log._id), deps).catch((e) => console.error("webhook", e));
  }

  router.get("/meta", (req, res) => {
    const { "hub.mode": mode, "hub.verify_token": token, "hub.challenge": challenge } = req.query;
    if (mode !== "subscribe" || !same(token, env.META_VERIFY_TOKEN)) { res.sendStatus(403); return; }
    res.type("text/plain").send(String(challenge));
  });

  router.post("/meta", async (req, res) => {
    const body = bytes(req.body);
    if (!verifySignature(deps.appSecret ?? "", body, req.get("x-hub-signature-256"))) { res.sendStatus(401); return; }
    await accept("meta", parse(body), res);
  });

  router.all("/combot/:secret", async (req, res) => {
    if (!same(req.params.secret, env.COMBOT_WEBHOOK_SECRET)) { res.sendStatus(404); return; }
    if (req.method !== "POST") { res.sendStatus(200); return; }
    await accept("combot", parse(bytes(req.body)), res);
  });

  /** One run for a set of fields, or for each set in a list. The newest set is kept as the example for the canvas. */
  const pace = rateLimit({ windowMs: 60_000, limit: 600, keyGenerator: (req) => String(req.params.key), message: { error: "Too many calls. Wait a minute." } });
  router.post("/workflow/:key", pace, async (req, res) => {
    const workflow = await Workflow.findOne({ key: String(req.params.key), on: "webhook" }).select("active").lean();
    if (!workflow) { res.status(404).json({ error: "No workflow has this address." }); return; }
    const body = parse(bytes(req.body));
    const sets = (Array.isArray(body) ? body : [body]).filter((s) => s !== null && typeof s === "object").map(wordsFrom).filter((s) => Object.keys(s).length);
    if (!sets.length) { res.status(400).json({ error: 'Send JSON with at least one field, such as {"phone": "9800000001"}.' }); return; }
    if (sets.length > MAX_SETS) { res.status(413).json({ error: `Send up to ${MAX_SETS} at a time.` }); return; }
    await Workflow.updateOne({ _id: workflow._id }, { sample: { data: sets.at(-1)!, at: new Date().toISOString() } }, { timestamps: false });
    if (workflow.active) await addRuns(workflow._id, sets.map((data) => ({ data })));
    res.json({ ok: true, runs: workflow.active ? sets.length : 0, ...(workflow.active ? {} : { note: "The workflow is off. The data was kept as an example." }) });
  });
  router.all("/workflow/:key", (_req, res) => { res.status(405).json({ error: "This address takes a POST with JSON from another program." }); });
  return router;
}

/** Without a body, Express leaves something that is not a Buffer. */
const bytes = (body: unknown) => (Buffer.isBuffer(body) ? body : Buffer.alloc(0));

/** JSON, or a web form, or else the plain text: com.bot's format is not published, so whatever comes is kept. */
function parse(body: Buffer): unknown {
  const text = body.toString("utf8");
  try { return JSON.parse(text); } catch { /* not JSON */ }
  const form = Object.fromEntries(new URLSearchParams(text));
  return /^[\w.[\]%-]+=/.test(text) ? form : text;
}

function same(given: unknown, secret: string): boolean {
  if (!secret || typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(secret)];
  return a.length === b.length && timingSafeEqual(a, b);
}
