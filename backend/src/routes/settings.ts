import { Router } from "express";
import type { Types } from "mongoose";
import { z } from "zod";
import { HOOK_EVENTS, type Hook as HookRow, type HookEvent, type Settings, type WebhookCall } from "../../../shared/api.ts";
import { sheetIdFrom } from "../../../shared/flow.ts";
import type { Env } from "../env.ts";
import { HttpError, idOf, me, read, requireAccess } from "../http.ts";
import { Connection, Hook, HookCall, SheetRow, WebhookLog, type HookFields } from "../models.ts";
import { record } from "../services/activity.ts";
import { metaAddress } from "../services/connections.ts";
import type { Deps } from "../services/conversation.ts";
import { hookUrlProblem, newSecret } from "../services/hooks.ts";
import { retryRows, STUCK } from "../services/sheets.ts";

/** The address of this app, without / at the end. */
export const siteUrl = (env: Env) => (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL).replace(/\/$/, "");

export function settingsRoutes(env: Env, deps: Deps) {
  const router = Router();
  router.use(requireAccess("connections"));

  router.get("/", async (req, res) => {
    const site = siteUrl(env) || `${req.protocol}://${req.host}`;
    let numberError: string | null = null;
    const [number, waiting, failed, example, connection] = await Promise.all([
      deps.account?.health().catch((e: unknown) => { numberError = e instanceof Error ? e.message : "WhatsApp did not answer"; return null; }) ?? null,
      SheetRow.countDocuments({ status: "waiting" }), SheetRow.countDocuments({ status: "failed" }), SheetRow.findOne(STUCK).sort({ at: -1 }),
      Connection.findOne({ kind: "whatsapp" }).lean(),
    ]);
    const settings: Settings = {
      meta: {
        webhookUrl: metaAddress(site), verifyToken: env.META_VERIFY_TOKEN || null, sends: deps.sender.ready, number, numberError,
        // Without a connection, only the server's own settings can be looked at.
        receives: connection ? !!connection.details.receives : !!deps.appSecret && !!env.META_VERIFY_TOKEN, silent: connection?.details.silent || null, connected: !!connection,
      },
      combot: { webhookUrl: env.COMBOT_WEBHOOK_SECRET ? `${site}/webhooks/combot/${env.COMBOT_WEBHOOK_SECRET}` : null },
      google: { email: deps.sheetsEmail ?? null },
      rows: { waiting, failed, error: example?.error ?? null },
    };
    res.json(settings);
  });

  router.get("/webhooks", async (_req, res) => {
    const calls = await WebhookLog.find().sort({ at: -1 }).limit(30);
    res.json(calls.map((c): WebhookCall => ({ id: String(c._id), source: c.source, status: c.status, error: c.error ?? null, at: c.at.toISOString(), raw: c.raw })));
  });

  const hookRow = async (h: HookFields & { _id: Types.ObjectId }): Promise<HookRow> => {
    const [last, waiting] = await Promise.all([HookCall.findOne({ hookId: h._id }).sort({ at: -1 }).lean(), HookCall.countDocuments({ hookId: h._id, status: "waiting" })]);
    return { id: String(h._id), name: h.name, url: h.url, events: h.events, active: h.active, secret: h.secret, lastError: last?.error ?? null, waiting };
  };
  const HookBody = z.object({
    name: z.string().trim().min(1, "give it a name").max(80), url: z.string().trim().max(1000).superRefine((v, ctx) => { const problem = hookUrlProblem(v); if (problem) ctx.addIssue(problem); }),
    events: z.array(z.enum(Object.keys(HOOK_EVENTS) as [HookEvent, ...HookEvent[]])).min(1, "choose at least one"), active: z.boolean().default(true),
  });
  // They hold a secret key, so looking at them needs the right to change them.
  router.use("/hooks", requireAccess("connections", "change"));
  /** The one of n8n has a page of its own. */
  const TRIGGERS = { n8n: { $ne: true } };
  router.get("/hooks", async (_req, res) => { res.json(await Promise.all((await Hook.find(TRIGGERS).sort({ createdAt: 1 }).lean()).map(hookRow))); });
  router.post("/hooks", async (req, res) => {
    const made = await Hook.create({ ...read(HookBody, req.body), secret: newSecret() });
    await record(me(res), `Connected the app ${made.name}`, "/triggers");
    res.status(201).json(await hookRow(made));
  });
  router.put("/hooks/:id", async (req, res) => {
    const hook = await Hook.findOneAndUpdate({ _id: idOf(req), ...TRIGGERS }, read(HookBody, req.body), { returnDocument: "after" });
    if (!hook) throw new HttpError(404, "Not found.");
    res.json(await hookRow(hook));
  });
  router.delete("/hooks/:id", async (req, res) => {
    const hook = await Hook.findOneAndDelete({ _id: idOf(req), ...TRIGGERS });
    if (hook) await record(me(res), `Disconnected the app ${hook.name}`, "/triggers");
    res.json({});
  });

  /** The headings of a sheet, to pick from in the bot builder. */
  router.post("/sheets/check", async (req, res) => {
    const { link, tab } = read(z.object({ link: z.string(), tab: z.string().trim().min(1, "write the tab's name") }), req.body);
    const id = sheetIdFrom(link);
    if (!id) throw new HttpError(400, "This is not a Google Sheet link.");
    if (!deps.sheets) throw new HttpError(409, "Google Sheets is not connected yet. Open Automations, then Connections.");
    try {
      res.json({ headers: (await deps.sheets.headers(id, tab)).filter((h) => h.trim()) });
    } catch (e) {
      throw new HttpError(409, e instanceof Error ? e.message : "Google did not answer.");
    }
  });

  router.post("/sheets/retry", async (_req, res) => {
    await retryRows();
    res.json({});
  });
  return router;
}
