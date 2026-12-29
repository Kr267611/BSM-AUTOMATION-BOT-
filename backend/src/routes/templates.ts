import { Router } from "express";
import { z } from "zod";
import type { TemplateList } from "../../../shared/api.ts";
import type { TemplateContent } from "../../../shared/template.ts";
import { HttpError, idOf, me, read, requireAccess } from "../http.ts";
import { Template } from "../models.ts";
import { record } from "../services/activity.ts";
import { isDuplicate } from "../services/contacts.ts";
import type { Deps } from "../services/conversation.ts";
import { connected, deleteTemplate, findTemplate, submitTemplate, syncTemplates, templateRow } from "../services/templates.ts";

const text = z.string().max(4000);
const Content: z.ZodType<TemplateContent> = z.object({
  header: z.object({ kind: z.enum(["none", "text", "image", "video", "document"]), text }), body: text, footer: text,
  buttons: z.array(z.object({ kind: z.enum(["reply", "url", "phone"]), text, value: text })).max(20), samples: z.record(z.string().max(80), z.string().max(500)),
});
export const TemplateBody = z.object({
  name: z.string().trim().min(1, "give the template a name").max(512), language: z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/), category: z.enum(["MARKETING", "UTILITY"]),
  content: Content, fileId: z.string().regex(/^[a-f0-9]{24}$/).nullable().default(null),
});
const taken = (e: unknown) => (isDuplicate(e) ? new HttpError(409, "There is already a template with this name in this language.") : e);

export function templateRoutes(deps: Deps) {
  const router = Router();

  // For everyone: whoever may write to a party needs a template once 24 hours have passed.
  router.get("/", async (_req, res) => {
    const items = (await Template.find().sort({ updatedAt: -1 })).map(templateRow);
    res.json({ items, connected: !!deps.account?.hasTemplates } satisfies TemplateList);
  });
  router.use(requireAccess("templates", "change"));

  router.post("/", async (req, res) => {
    try { res.status(201).json(templateRow(await Template.create(read(TemplateBody, req.body)))); } catch (e) { throw taken(e); }
  });

  router.put("/:id", async (req, res) => {
    const change = read(TemplateBody, req.body);
    const template = await findTemplate(idOf(req));
    if (!["Draft", "Rejected", "Paused"].includes(template.status)) throw new HttpError(409, "This template is at Meta and cannot be changed now. Copy it and change the copy.");
    // Meta keeps the name and language that it once got.
    template.set(template.metaId ? { ...change, name: template.name, language: template.language } : change);
    try { res.json(templateRow(await template.save())); } catch (e) { throw taken(e); }
  });

  router.post("/:id/submit", async (req, res) => {
    const template = await submitTemplate(await findTemplate(idOf(req)), connected(deps.account));
    await record(me(res), `Sent the template ${template.name} to Meta`, "/templates");
    res.json(templateRow(template));
  });

  router.post("/sync", async (_req, res) => {
    try { await syncTemplates(connected(deps.account)); } catch (e) { throw e instanceof HttpError ? e : new HttpError(409, `Meta did not answer. ${e instanceof Error ? e.message : ""}`); }
    res.json({});
  });

  router.delete("/:id", async (req, res) => {
    const template = await findTemplate(idOf(req));
    await deleteTemplate(template, deps.account);
    await record(me(res), `Deleted the template ${template.name}`, "/templates");
    res.json({});
  });
  return router;
}
