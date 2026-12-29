import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { flowOf } from "../flowSchema.ts";
import { HttpError, idOf, me, mayHere, read, requireAccess } from "../http.ts";
import { WorkflowRun, type WorkflowDoc } from "../models.ts";
import { record } from "../services/activity.ts";
import { connectionNames } from "../services/connections.ts";
import type { Deps } from "../services/conversation.ts";
import { Period } from "../services/days.ts";
import { newSecret } from "../services/hooks.ts";
import { addRuns } from "../services/runs.ts";
import { runPage, workflowStats } from "../services/workflowStats.ts";
import { stopRuns } from "../services/workflowRuns.ts";
import { testWorkflow } from "../services/workflowTest.ts";
import { findWorkflow, makeWorkflow, saveWorkflow, segmentNames, switchWorkflow, workflowFull, workflowRows } from "../services/workflows.ts";
import { workflowStarters } from "../starters.ts";

const Name = z.string().trim().min(1, "give the workflow a name").max(100);
const Data = z.record(z.string().max(100), z.string().max(2000));
const Flow = flowOf("workflow");

export function workflowRoutes(deps: Deps) {
  const router = Router();
  // Whoever may only look can test too, so this comes first.
  router.post("/test", requireAccess("workflows", "see"), async (req, res) => {
    const { flow, data } = read(z.object({ flow: Flow, data: Data }), req.body);
    res.json(await testWorkflow(flow, data, mayHere(res, "workflows", "change"), deps));
  });

  router.use(requireAccess("workflows"));
  // Whoever has the address can start the workflow, so only people who may change it see it.
  const full = (req: Request, res: Response, w: WorkflowDoc) => workflowFull(w, mayHere(res, "workflows", "change") ? deps.siteUrl || `${req.protocol}://${req.host}` : null);

  router.get("/", async (_req, res) => { res.json(await workflowRows()); });
  /** Only names, for whoever draws workflows without the right to see connections or contacts. */
  router.get("/connections", async (_req, res) => { res.json(await connectionNames()); });
  router.get("/segments", async (_req, res) => { res.json(await segmentNames()); });
  router.get("/analytics", async (req, res) => { res.json(await workflowStats(read(Period, req.query).days)); });

  router.post("/", async (req, res) => {
    const { name, start } = read(z.object({ name: Name, start: z.enum(["empty", "bands", "closed", "reminder"]).default("empty") }), req.body);
    res.status(201).json(full(req, res, await makeWorkflow(name, workflowStarters[start](), me(res))));
  });

  router.get("/runs", async (req, res) => {
    const { workflow, status, page } = read(z.object({ workflow: z.string().regex(/^[a-f0-9]{24}$/).optional(), status: z.enum(["all", "waiting", "failed"]).default("all"), page: z.coerce.number().int().min(0).default(0) }), req.query);
    res.json(await runPage({ ...(workflow ? { workflowId: workflow } : {}), ...(status === "all" ? {} : { status }) }, page));
  });
  /** Goes on at the box where it stopped. */
  router.post("/runs/:id/retry", async (req, res) => {
    const run = await WorkflowRun.findOneAndUpdate({ _id: idOf(req), status: "failed" }, { status: "waiting", tries: 0, nextTryAt: new Date(), endedAt: null });
    if (!run) throw new HttpError(409, "This run is no longer waiting for a new try.");
    res.json({});
  });
  router.post("/runs/:id/stop", async (req, res) => {
    if (!(await stopRuns({ _id: idOf(req) }))) throw new HttpError(409, "This run does not wait any more.");
    res.json({});
  });
  /** Stops all runs of a workflow that wait. */
  router.post("/:id/stop", async (req, res) => {
    const workflow = await findWorkflow(idOf(req));
    const stopped = await stopRuns({ workflowId: String(workflow._id) });
    await record(me(res), `Stopped ${stopped} waiting runs of the workflow ${workflow.name}`, `/automations/runs?workflow=${workflow._id}`);
    res.json({ stopped });
  });

  router.get("/:id", async (req, res) => { res.json(full(req, res, await findWorkflow(idOf(req)))); });
  router.get("/:id/sample", async (req, res) => { res.json((await findWorkflow(idOf(req))).sample); });

  router.put("/:id", async (req, res) => {
    const workflow = await saveWorkflow(idOf(req), read(z.object({ name: Name, flow: Flow, version: z.number().int() }), req.body), me(res));
    if (workflow.active) await record(me(res), `Changed the workflow ${workflow.name} while it is on`, `/automations/${workflow._id}`);
    res.json(full(req, res, workflow));
  });

  router.post("/:id/active", async (req, res) => {
    const { active } = read(z.object({ active: z.boolean() }), req.body);
    const workflow = await switchWorkflow(idOf(req), active);
    await record(me(res), `Switched the workflow ${workflow.name} ${active ? "on" : "off"}`, `/automations/${workflow._id}`);
    res.json(full(req, res, workflow));
  });

  /** The same as a call from another program, or as its time of the day. */
  router.post("/:id/run", async (req, res) => {
    const { data } = read(z.object({ data: Data }), req.body);
    const workflow = await findWorkflow(idOf(req));
    if (workflow.on !== "webhook" && workflow.on !== "time") throw new HttpError(409, "This workflow starts by itself when something happens in the app.");
    if (!workflow.active) throw new HttpError(409, "Switch the workflow on first.");
    await addRuns(workflow._id, [{ data }]);
    await record(me(res), `Ran the workflow ${workflow.name} by hand`, `/automations/runs?workflow=${workflow._id}`);
    res.status(201).json({});
  });

  /** A new address, for when the old one got into the wrong hands. The old one stops at once. */
  router.post("/:id/address", async (req, res) => {
    const workflow = await findWorkflow(idOf(req));
    workflow.key = newSecret();
    await workflow.save();
    await record(me(res), `Gave the workflow ${workflow.name} a new address`, `/automations/${workflow._id}`);
    res.json(full(req, res, workflow));
  });

  router.post("/:id/copy", async (req, res) => {
    const { name, flow } = await findWorkflow(idOf(req));
    res.status(201).json(full(req, res, await makeWorkflow(`${name.slice(0, 90)} (copy)`, flow, me(res))));
  });

  router.delete("/:id", async (req, res) => {
    const workflow = await findWorkflow(idOf(req));
    await workflow.deleteOne();
    await WorkflowRun.deleteMany({ workflowId: workflow._id, status: "waiting" });
    await record(me(res), `Deleted the workflow ${workflow.name}`, "/automations");
    res.status(204).end();
  });
  return router;
}
