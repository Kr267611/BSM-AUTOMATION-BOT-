import { Router } from "express";
import { z } from "zod";
import type { Settings, WebhookCall } from "../../../shared/api.ts";
import { sheetIdFrom } from "../../../shared/flow.ts";
import type { Env } from "../env.ts";
import { HttpError, read, requireRole } from "../http.ts";
import { SheetRow, WebhookLog } from "../models.ts";
import { retryRows, STUCK, type SheetsClient } from "../services/sheets.ts";

export type Sheets = { email: string; client: SheetsClient } | null;

export function settingsRoutes(env: Env, sheets: Sheets) {
  const router = Router();
  router.use(requireRole("Admin", "MIS"));

  router.get("/", async (req, res) => {
    const site = env.PUBLIC_URL.replace(/\/$/, "") || `${req.protocol}://${req.host}`;
    const names = ["META_ACCESS_TOKEN", "META_PHONE_NUMBER_ID", "META_APP_SECRET", "META_VERIFY_TOKEN"] as const;
    const [waiting, failed, example] = await Promise.all([
      SheetRow.countDocuments({ status: "waiting" }), SheetRow.countDocuments({ status: "failed" }), SheetRow.findOne(STUCK).sort({ at: -1 }),
    ]);
    const settings: Settings = {
      meta: { webhookUrl: `${site}/webhooks/meta`, verifyToken: env.META_VERIFY_TOKEN || null, missing: names.filter((n) => !env[n]) },
      combot: { webhookUrl: env.COMBOT_WEBHOOK_SECRET ? `${site}/webhooks/combot/${env.COMBOT_WEBHOOK_SECRET}` : null },
      google: { email: sheets?.email ?? null },
      rows: { waiting, failed, error: example?.error ?? null },
    };
    res.json(settings);
  });

  router.get("/webhooks", async (_req, res) => {
    const calls = await WebhookLog.find().sort({ at: -1 }).limit(30);
    res.json(calls.map((c): WebhookCall => ({ id: String(c._id), source: c.source, status: c.status, error: c.error ?? null, at: c.at.toISOString(), raw: c.raw })));
  });

  /** The headings of a sheet, to pick from in the bot builder. */
  router.post("/sheets/check", async (req, res) => {
    const { link, tab } = read(z.object({ link: z.string(), tab: z.string().trim().min(1, "write the tab's name") }), req.body);
    const id = sheetIdFrom(link);
    if (!id) throw new HttpError(400, "This is not a Google Sheet link.");
    if (!sheets) throw new HttpError(409, "Google Sheets is not set up yet. See Connections.");
    try {
      res.json({ headers: (await sheets.client.headers(id, tab)).filter((h) => h.trim()) });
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
