import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { LIMITS } from "../../../shared/flow.ts";
import { APP_KEY } from "../../../shared/n8n.ts";
import { HttpError, me, mayHere, read, requireAccess, sameText, seesAll } from "../http.ts";
import { N8nFile } from "../models.ts";
import { record } from "../services/activity.ts";
import type { Deps } from "../services/conversation.ts";
import { hookUrlProblem } from "../services/hooks.ts";
import { addN8nFile, findLink, heard, n8nFull, n8nHome, n8nList, N8nWorkflow, newKey, removeLink, saveLink, sendForN8n, templateFromN8n, testLink } from "../services/n8n.ts";

/** n8n gives a number as a number when a cell holds one. */
const words = (max: number) => z.union([z.string(), z.number()]).transform((v) => String(v).trim()).pipe(z.string().max(max, `it is longer than ${max} characters`));
const language = z.string().regex(/^[a-z]{2,3}(_[A-Z]{2})?$/).default("en");
const Send = z.object({
  phone: words(60).default(""), name: words(200).nullish(), ref: words(200).nullish(), template: words(512).nullish(), language, values: z.array(words(1000)).max(50).default([]), text: words(LIMITS.text).nullish(), noOffers: z.boolean().default(false),
}).refine((b) => !b.template !== !b.text, "give either a template or a text").refine((b) => !b.noOffers || b.text, "noOffers goes with a text");
const Template = z.object({
  name: words(512).refine(Boolean, "give the template a name"), language, category: z.enum(["MARKETING", "UTILITY"]).default("MARKETING"), text: words(4000), samples: z.array(words(500)).max(50).default([]), footer: words(200).default(""), buttons: z.array(words(200)).max(20).default([]),
});

/** What n8n calls. */
export function n8nCalls(deps: Deps) {
  const router = Router();
  router.use(rateLimit({ windowMs: 60_000, limit: 600, message: { error: "Too many calls. Wait a minute." } }));
  const answer = (job: (body: unknown) => Promise<object>) => async (req: Request, res: Response) => {
    const link = await findLink();
    if (!link || !sameText(req.get(APP_KEY), link.secret)) throw new HttpError(401, `This is not the key of the app. Put the key from the page n8n into the header ${APP_KEY}.`);
    res.json(await heard(link, deps, () => job(req.body)));
  };
  router.post("/send", answer(async (body) => {
    const { template, text, values, language, noOffers, ...who } = read(Send, body);
    const to = { phone: who.phone, name: who.name || null, ref: who.ref || null };
    return sendForN8n(text ? { ...to, text, noOffers } : { ...to, template: template!, language, values }, deps);
  }));
  router.post("/template", answer((body) => templateFromN8n(read(Template, body), deps)));
  router.all("/{*path}", () => { throw new HttpError(404, "n8n sends a POST to /webhooks/n8n/send or /webhooks/n8n/template."); });
  return router;
}

const ID = /^[\w-]{1,64}$/;
const idIn = (req: Request) => { const id = String(req.params.id); if (!ID.test(id)) throw new HttpError(404, "Not found."); return id; };

/** The page n8n. */
export function n8nRoutes(deps: Deps) {
  const router = Router();
  router.use(requireAccess("workflows", "see"));
  const home = async (req: Request, res: Response) => { res.json(await n8nHome(deps.siteUrl || `${req.protocol}://${req.host}`, { change: mayHere(res, "connections", "change"), everyone: seesAll(res) })); };
  router.get("/", home);
  router.get("/workflows", async (_req, res) => { res.json(await n8nList(deps)); });
  router.get("/workflows/:id", async (req, res) => { res.json(await n8nFull(idIn(req), deps)); });

  router.use("/files", requireAccess("workflows", "change"));
  router.post("/files", async (req, res) => {
    const file = N8nWorkflow.safeParse(req.body);
    if (!file.success) throw new HttpError(400, "This is not a workflow from n8n. Open the workflow there, choose Download in its menu, and add that file.");
    const id = await addN8nFile(file.data, deps.now());
    await record(me(res), `Added the n8n workflow ${file.data.name} from a file`, `/n8n/${id}`);
    res.status(201).json({ id });
  });
  router.delete("/files/:id", async (req, res) => { await N8nFile.deleteOne({ _id: idIn(req) }); res.json({}); });

  // The key opens the way to every party's number.
  router.use("/link", requireAccess("connections", "change"));
  router.put("/link", async (req, res) => {
    const { answers } = read(z.object({ answers: z.string().trim().max(1000).superRefine((v, ctx) => { const problem = v && hookUrlProblem(v); if (problem) ctx.addIssue(problem); }) }), req.body);
    const isNew = !(await findLink());
    await saveLink(answers, deps);
    await record(me(res), isNew ? "Connected n8n" : "Changed where n8n gets the answers", "/n8n");
    await home(req, res);
  });
  router.post("/link/test", async (req, res) => { await testLink(deps); await home(req, res); });
  router.post("/link/key", async (req, res) => {
    await newKey();
    await record(me(res), "Made a new key for n8n", "/n8n");
    await home(req, res);
  });
  router.delete("/link", async (req, res) => {
    await removeLink();
    await record(me(res), "Disconnected n8n", "/n8n");
    await home(req, res);
  });
  return router;
}
