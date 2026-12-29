/** n8n beside this app: it sends through here, hears the answers, and its workflows can be looked at. */
import { createHash } from "node:crypto";
import { z } from "zod";
import { siteOf } from "../../../shared/connection.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { APP_KEY, N8N_API_KEY, type N8nBox, type N8nDrawing, type N8nFull, type N8nHome, type N8nList, type N8nRow, type N8nRun } from "../../../shared/n8n.ts";
import { emptyTemplate, MEDIA_HEADERS, slotsOf, templateProblems, type Category, type TemplateContent, type TemplateStatus } from "../../../shared/template.ts";
import { HttpError } from "../http.ts";
import { Connection, Contact, Hook, HookCall, Message, N8nFile, Template, type HookFields, type TemplateDoc } from "../models.ts";
import { NO_WHATSAPP } from "../whatsapp/sender.ts";
import { callOut, tryCall } from "./callOut.ts";
import { sendTemplate } from "./campaigns.ts";
import { callAs } from "./connections.ts";
import { findOrCreateContact, isDuplicate, optOut } from "./contacts.ts";
import type { Deps } from "./conversation.ts";
import { newSecret, whyNot } from "./hooks.ts";
import { sendText } from "./outbox.ts";
import { submitTemplate, valuesFrom } from "./templates.ts";
import { headerOnce, noNumber } from "./workflowRuns.ts";

/* The link: one key, and the address for answers. */

export const findLink = () => Hook.findOne({ n8n: true }).lean();

async function needLink() {
  const link = await findLink();
  if (!link) throw new HttpError(404, "n8n is not connected.");
  return link;
}

/** Connects n8n, or changes where the answers go. A new address is tried at once, but kept in any case: n8n may still need to publish it. */
export async function saveLink(answers: string, deps: Deps) {
  await Hook.updateOne({ n8n: true }, { $set: { url: answers, problem: null }, $setOnInsert: { name: "n8n", secret: newSecret(), events: ["message.received"], active: true } }, { upsert: true });
  if (answers) await testLink(deps);
}

/** A call that n8n's box lets pass without a run, because it is no message. */
export async function testLink(deps: Deps) {
  const { _id, url, secret } = await needLink();
  if (!url) throw new HttpError(409, "There is no address for answers yet.");
  const { error, status } = await tryCall({ method: "POST", url, headers: { [APP_KEY]: secret }, body: JSON.stringify({ event: "test", at: deps.now().toISOString() }) }, deps.callOut ?? callOut);
  await Hook.updateOne({ _id }, { problem: error && whyNot(status) });
}

export async function newKey() {
  await Hook.updateOne({ _id: (await needLink())._id }, { secret: newSecret(), heardAt: null, refused: null });
}

export async function removeLink() {
  const { _id } = await needLink();
  await Hook.deleteOne({ _id });
  await HookCall.deleteMany({ hookId: _id, status: "waiting" });
}

const SHOWN = 20;

export async function n8nHome(site: string, may: { change: boolean; everyone: boolean }): Promise<N8nHome> {
  const link = await findLink();
  const [waiting, sent] = await Promise.all([link ? HookCall.countDocuments({ hookId: link._id, status: "waiting" }) : 0, may.everyone ? Message.find({ n8n: true }).sort({ at: -1 }).limit(SHOWN).lean() : null]);
  const names = new Map((sent ? await Contact.find({ _id: { $in: sent.map((m) => m.contactId) } }).select("name phone").lean() : []).map((c) => [String(c._id), c.name || (c.phone ? `+${c.phone}` : "")]));
  return {
    connected: !!link,
    link: link && may.change ? {
      key: link.secret, send: `${site}/webhooks/n8n/send`, template: `${site}/webhooks/n8n/template`, answers: link.url, problem: link.problem ?? null, waiting,
      heardAt: link.heardAt?.toISOString() ?? null, refused: link.refused ?? null,
    } : null,
    messages: sent && sent.map((m) => ({ id: String(m._id), contactId: String(m.contactId), contactName: names.get(String(m.contactId)) ?? "", text: m.text, status: m.status, error: m.error ?? null, at: m.at.toISOString() })),
  };
}

/** Notes how a call from n8n went, so that the page can say so. A refusal goes back to n8n in its words. */
export async function heard<T>(link: Pick<HookFields, "url"> & { _id: unknown }, deps: Deps, job: () => Promise<T>): Promise<T> {
  const note = (refused: string | null) => Hook.updateOne({ _id: link._id }, { heardAt: deps.now(), refused });
  try {
    const answer = await job();
    await note(null);
    return answer;
  } catch (e) {
    await note(e instanceof HttpError ? e.message : "The app had a problem of its own");
    throw e;
  }
}

/* What n8n asks for. */

export type N8nSend = { phone: string; name: string | null; ref: string | null } & ({ text: string; noOffers: boolean } | { template: string; language: string; values: string[] });

export async function sendForN8n(order: N8nSend, deps: Deps): Promise<{ ok: true; id: string; chat: string; again?: true }> {
  const done = (m: { _id: unknown; contactId: unknown }, again = false) => ({ ok: true as const, id: String(m._id), chat: `${deps.siteUrl ?? ""}/chats/${String(m.contactId)}`, ...(again ? { again: true as const } : {}) });
  const before = () => (order.ref ? Message.findOne({ ref: order.ref }).lean() : null);
  const known = await before();
  if (known) return done(known, true);

  const phone = phoneFrom(order.phone);
  if (!phone) throw new HttpError(422, `${noNumber(order.phone)}.`);
  // Looked at before the party becomes a contact, so that a wrong name leaves nothing behind.
  const template = "template" in order ? await usable(order.template, order.language) : null;
  const contact = await findOrCreateContact({ phone, waUserId: null, name: order.name });
  if ("text" in order && order.noOffers) {
    optOut(contact, deps.now());
    await contact.save();
  }
  if (!deps.sender.ready) throw new HttpError(409, `${NO_WHATSAPP}.`);
  const by = { n8n: true as const, ...(order.ref ? { ref: order.ref } : {}) };
  try {
    const { message, error } = "text" in order ? await sendText(contact, { text: order.text }, by, deps) : await (async () => {
      if (template!.category !== "UTILITY" && contact.optedOut) throw new HttpError(409, "They asked for no offers.");
      const { values, missing } = valuesFrom(template!.content, Object.fromEntries(slotsOf(template!.content).map(({ key }, i) => [key, order.values[i] ?? ""])));
      if (missing) throw new HttpError(422, `${missing}.`);
      return sendTemplate(contact, template!, values, await headerOf(template!, deps), by, deps);
    })();
    if (!error) return done(message);
    // The next try with this ref is a new message.
    await Message.updateOne({ _id: message._id }, { $unset: { ref: 1 } });
    throw new HttpError(409, `${message.error!.replace(/\.$/, "")}.`);
  } catch (e) {
    // Another call with the same ref was faster.
    const first = isDuplicate(e) ? await before() : null;
    if (first) return done(first, true);
    throw e;
  }
}

async function usable(name: string, language: string): Promise<TemplateDoc> {
  const template = await Template.findOne({ name, language });
  if (!template) throw new HttpError(404, `There is no template "${name}" in the app (language ${language}).`);
  if (template.unsupported) throw new HttpError(409, template.unsupported);
  if (template.status !== "Approved") throw new HttpError(409, template.status === "Draft" || template.status === "Pending" ? `Meta has not approved "${name}" yet.` : `"${name}" cannot be sent: ${template.reason ?? template.status.toLowerCase()}.`);
  return template;
}

export async function headerOf(template: TemplateDoc, deps: Deps) {
  if (!template.fileId || !MEDIA_HEADERS.includes(template.content.header.kind)) return null;
  try { return await headerOnce(String(template.fileId), deps); } catch (e) { throw new HttpError(409, `The picture or file could not be sent. ${e instanceof Error ? e.message : ""}`); }
}

export type N8nTemplate = { name: string; language: string; category: Category; text: string; samples: string[]; footer: string; buttons: string[] };

/** Writes the template, or changes a draft, and sends it to Meta when that is possible. What is at Meta already stays as it is. */
export async function templateFromN8n({ name, language, category, text, samples, footer, buttons }: N8nTemplate, deps: Deps): Promise<{ ok: true; status: TemplateStatus; note?: string }> {
  const content: TemplateContent = { ...emptyTemplate(), body: text, footer, buttons: buttons.map((b) => ({ kind: "reply", text: b, value: "" })) };
  content.samples = Object.fromEntries(slotsOf(content).map(({ key }, i) => [key, samples[i] ?? ""]));
  const known = await Template.findOne({ name, language });
  if (known && !["Draft", "Rejected", "Paused"].includes(known.status)) {
    const texts = (c: TemplateContent) => JSON.stringify([c.body.trim(), c.footer.trim(), c.buttons.map((b) => b.text)]);
    return { ok: true, status: known.status, ...(texts(known.content) === texts(content) ? {} : { note: "It is at Meta already, so its text was not changed." }) };
  }
  const [problem] = templateProblems(name, content);
  if (problem) throw new HttpError(422, problem);
  const template = await (known ? known.set({ category, content, fileId: null }).save() : Template.create({ name, language, category, content }));
  if (!deps.account?.hasTemplates) return { ok: true, status: template.status, note: "It is saved in the app. WhatsApp is not connected yet, so Meta has not seen it." };
  return { ok: true, status: (await submitTemplate(template, deps.account)).status };
}

/* Its workflows, to look at. */

const Links = z.record(z.string(), z.array(z.array(z.object({ node: z.string() })).nullable()));
export const N8nWorkflow = z.object({
  id: z.string().regex(/^[\w-]{1,64}$/).optional(), name: z.string().min(1).max(300), active: z.boolean().optional(), isArchived: z.boolean().optional(),
  nodes: z.array(z.object({
    id: z.string().optional(), name: z.string(), type: z.string(), position: z.tuple([z.number(), z.number()]), disabled: z.boolean().optional(), onError: z.string().optional(), parameters: z.record(z.string(), z.unknown()).default({}),
  })).max(500),
  connections: z.record(z.string(), Links),
});
export type N8nWorkflow = z.infer<typeof N8nWorkflow>;
type Node = N8nWorkflow["nodes"][number];

const NOTE = "n8n-nodes-base.stickyNote";
const kindOf = (type: string) => type.slice(type.lastIndexOf(".") + 1);

/** The names of the ways out. A single one has no name. */
function outputsOf(node: Node, used: number): string[] {
  const kind = kindOf(node.type);
  const rules = (node.parameters.rules as { values?: { outputKey?: unknown }[] } | undefined)?.values;
  const names = kind === "if" ? ["True", "False"] : kind === "splitInBatches" ? ["Done", "Loop"]
    : kind === "switch" && Array.isArray(rules) ? rules.map((r, i) => (typeof r.outputKey === "string" && r.outputKey) || String(i + 1)) : [""];
  if (node.onError === "continueErrorOutput") names.push("Error");
  while (names.length < used) names.push(names.length === 1 && !names[0] ? "2" : String(names.length + 1));
  return names;
}

/** What may be shown of a workflow: names, places, lines and notes. The settings of the boxes can hold addresses and texts, so they stay out. */
export function drawingOf({ name, active, nodes, connections }: N8nWorkflow): N8nDrawing {
  const idOf = new Map(nodes.map((n) => [n.name, n.id ?? n.name]));
  const boxes = nodes.filter((n) => n.type !== NOTE);
  const number = (value: unknown, usual: number) => (typeof value === "number" && Number.isFinite(value) ? value : usual);
  return {
    name, active: active ?? null,
    boxes: boxes.map((n): N8nBox => ({ id: idOf.get(n.name)!, name: n.name, kind: kindOf(n.type), x: n.position[0], y: n.position[1], off: !!n.disabled, outputs: outputsOf(n, connections[n.name]?.main?.length ?? 1) })),
    notes: nodes.filter((n) => n.type === NOTE).map((n) => ({
      id: idOf.get(n.name)!, text: String(n.parameters.content ?? "").slice(0, 5000), x: n.position[0], y: n.position[1], width: number(n.parameters.width, 240), height: number(n.parameters.height, 160), colour: number(n.parameters.color, 1),
    })),
    lines: boxes.flatMap((n) => Object.entries(connections[n.name] ?? {}).flatMap(([type, ways]) => ways.flatMap((ends, output) => (ends ?? []).filter((end) => idOf.has(end.node)).map((end) => ({ from: idOf.get(n.name)!, output, to: idOf.get(end.node)!, part: type !== "main" }))))),
  };
}

export async function addN8nFile(workflow: N8nWorkflow, now: Date): Promise<string> {
  const id = workflow.id ?? createHash("sha256").update(workflow.name).digest("hex").slice(0, 16);
  await N8nFile.replaceOne({ _id: id }, { drawing: drawingOf(workflow), at: now }, { upsert: true });
  return id;
}

type Asked<T> = { data: T; problem: null } | { data: null; problem: string; gone: boolean };
type Source = { site: string | null; connectionId: string | null; ask: <T extends z.ZodType>(path: string, shape: T) => Promise<Asked<z.infer<T>>> };

/** Where the workflows come from. Without n8n's own key, only its address may be known. */
async function source(deps: Deps): Promise<Source> {
  const c = await Connection.findOne({ kind: "key", "details.field": new RegExp(`^${N8N_API_KEY}$`, "i") }).sort({ createdAt: 1 }).lean();
  const connectionId = c && String(c._id), site = c?.details.site ?? siteOf((await findLink())?.url ?? "");
  return {
    site, connectionId,
    async ask(path, shape) {
      const { text, error, status } = await callAs(connectionId!, { method: "GET", url: `${site}/api/v1/${path}`, headers: {}, body: null }, deps);
      if (error) return { data: null, problem: error, gone: status === 404 };
      let json: unknown = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      const read = shape.safeParse(json);
      return read.success ? { data: read.data, problem: null } : { data: null, problem: "It answered with something that this app cannot read", gone: false };
    },
  };
}

const Runs = z.object({ data: z.array(z.object({ id: z.coerce.string(), workflowId: z.coerce.string(), status: z.string().optional(), finished: z.boolean().optional(), startedAt: z.string().nullish() })) });
type Runs = z.infer<typeof Runs>["data"];
const OK: Record<string, boolean> = { success: true, error: false, crashed: false };
const runOf = (r: Runs[number]): N8nRun => ({ id: r.id, at: r.startedAt!, ok: r.status ? OK[r.status] ?? null : r.finished ?? null });
const started = (r: Runs[number]) => !!r.startedAt;

const rowOf = (id: string, d: N8nDrawing, site: string | null, more: Partial<N8nRow> = {}): N8nRow => ({ id, name: d.name, active: d.active, boxes: d.boxes.length, lastRun: null, url: site && `${site}/workflow/${id}`, fileAt: null, ...more });

/** Live from n8n when its key is here, and otherwise from files. */
export async function n8nList(deps: Deps): Promise<N8nList> {
  const { site, connectionId, ask } = await source(deps);
  let problem: string | null = null;
  if (connectionId) {
    const [workflows, runs] = await Promise.all([ask("workflows?limit=100&excludePinnedData=true", z.object({ data: z.array(N8nWorkflow) })), ask("executions?limit=100", Runs)]);
    if (workflows.data) {
      // The newest runs come first.
      const last = (id?: string) => runs.data?.data.find((r) => r.workflowId === id && started(r));
      return { site, connectionId, problem, items: workflows.data.data.filter((w) => w.id && !w.isArchived).map((w) => { const run = last(w.id); return rowOf(w.id!, drawingOf(w), site, { lastRun: run ? runOf(run) : null }); }) };
    }
    problem = workflows.problem;
  }
  return { site, connectionId, problem, items: (await N8nFile.find().sort({ at: -1 }).lean()).map((f) => rowOf(f._id, f.drawing, site, { fileAt: f.at.toISOString() })) };
}

export async function n8nFull(id: string, deps: Deps): Promise<N8nFull> {
  const { site, connectionId, ask } = await source(deps);
  let problem: string | null = null;
  if (connectionId) {
    const [workflow, runs] = await Promise.all([ask(`workflows/${id}?excludePinnedData=true`, N8nWorkflow), ask(`executions?workflowId=${id}&limit=10`, Runs)]);
    if (workflow.data) {
      const drawing = drawingOf(workflow.data), all = (runs.data?.data ?? []).filter(started).map(runOf);
      return { ...rowOf(id, drawing, site, { lastRun: all[0] ?? null }), drawing, runs: all };
    }
    problem = workflow.gone ? null : workflow.problem;
  }
  const file = await N8nFile.findById(id).lean();
  if (file) return { ...rowOf(id, file.drawing, site, { fileAt: file.at.toISOString() }), drawing: file.drawing, runs: [] };
  throw problem ? new HttpError(409, `n8n: ${problem}.`) : new HttpError(404, "This workflow is not here any more.");
}
