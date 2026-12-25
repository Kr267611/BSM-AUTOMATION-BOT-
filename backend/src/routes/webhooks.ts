import { timingSafeEqual } from "node:crypto";
import express, { Router, type Response } from "express";
import type { Env } from "../env.ts";
import { WebhookLog } from "../models.ts";
import type { Deps } from "../services/conversation.ts";
import { processCall } from "../services/webhooks.ts";
import { verifySignature } from "../whatsapp/inbound.ts";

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
    if (!verifySignature(env.META_APP_SECRET, body, req.get("x-hub-signature-256"))) { res.sendStatus(401); return; }
    await accept("meta", parse(body), res);
  });

  router.all("/combot/:secret", async (req, res) => {
    if (!same(req.params.secret, env.COMBOT_WEBHOOK_SECRET)) { res.sendStatus(404); return; }
    if (req.method !== "POST") { res.sendStatus(200); return; }
    await accept("combot", parse(bytes(req.body)), res);
  });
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
