/** Works off the runs of workflows. Each box is noted before it starts, so that a new try goes on where the last one stopped and repeats nothing. */
import { Types } from "mongoose";
import type { RunStep } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { boxTitle } from "../../../shared/flow.ts";
import { MEDIA_HEADERS } from "../../../shared/template.ts";
import { fill, NOT_IN_WORKFLOWS, runWorkflow, type Ports } from "../engine/run.ts";
import { Contact, SheetRow, Template, Workflow, WorkflowRun, type ContactDoc, type WorkflowRunDoc } from "../models.ts";
import { whatNext } from "../whatsapp/graph.ts";
import { alertTeam } from "./alerts.ts";
import { nextParties } from "./audience.ts";
import { headerFor, sendTemplate } from "./campaigns.ts";
import { nextNumber } from "./complaints.ts";
import { callAs } from "./connections.ts";
import { fieldsOf, findOrCreateContact, saveValue } from "./contacts.ts";
import { inOrder, type Deps } from "./conversation.ts";
import { contactData, tell } from "./hooks.ts";
import { addRuns } from "./runs.ts";
import { sharedRows } from "./sheets.ts";
import { valuesFrom } from "./templates.ts";
import { triggerOf } from "./workflows.ts";

const MAX_TRIES = 5;
/** A box that has not ended by then belonged to a server that stopped. */
const LOST_MS = 3 * 60_000;
const AT_ONCE = 10;

/** The other side may work again in a little while. */
class TryLater extends Error {}
export const NO_SHEETS = "Google Sheets is not connected yet. Open Automations, then Connections";

export async function runWorkflows(deps: Deps, stop: () => boolean = () => false) {
  const lost = new Date(deps.now().getTime() - LOST_MS);
  await WorkflowRun.updateMany({ status: "running", triedAt: { $lt: lost } }, { status: "failed", endedAt: deps.now(), error: "The server stopped in the middle of this run. A message may have gone out, so nothing was repeated" });
  const lane = async () => {
    while (!stop()) {
      const now = deps.now();
      const run = await WorkflowRun.findOneAndUpdate({ status: "waiting", nextTryAt: { $lte: now } }, { $set: { status: "running", triedAt: now }, $inc: { tries: 1 } }, { sort: { nextTryAt: 1, _id: 1 }, returnDocument: "after" });
      if (!run) return;
      await work(run, deps);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, lane));
}

async function work(run: WorkflowRunDoc, deps: Deps) {
  const keep = (change: object) => WorkflowRun.updateOne({ _id: run._id, status: "running" }, change);
  const vars = { ...run.vars };
  // The box that a new try starts with writes its step again.
  const steps = run.boxId && run.steps.at(-1)?.boxId === run.boxId ? run.steps.slice(0, -1) : [...run.steps];
  try {
    const workflow = await Workflow.findById(run.workflowId).lean();
    if (!workflow?.active) throw new Error("The workflow was switched off before this run");
    if (run.boxId && !workflow.flow.boxes.some((b) => b.id === run.boxId)) throw new Error("The box where this run goes on was deleted");
    const party = await partyOf(run, triggerOf(workflow.flow).party, deps);
    const pause: Pause = { until: null };
    const ports = portsFor({ run, vars, last: run.tries >= MAX_TRIES, party, steps, keep, pause }, deps);
    await runWorkflow(workflow.flow, run.boxId, vars, ports);
    await keep(pause.until ? { status: "waiting", boxId: pause.next, vars, steps, error: null, tries: 0, nextTryAt: pause.until } : { status: "done", boxId: null, vars, steps, error: null, endedAt: deps.now() });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (steps.length && !steps.at(-1)!.text) steps.at(-1)!.text = error;
    // Longer each time: 1, 2, 4 and 8 minutes.
    await keep(e instanceof TryLater ? { status: "waiting", steps, error, nextTryAt: new Date(deps.now().getTime() + 30_000 * 2 ** run.tries) } : { status: "failed", steps, error, endedAt: deps.now() });
  }
}

/** For people who want to stop runs that wait for a new try or in a "Wait" box. */
export const stopRuns = async (which: { _id: string } | { workflowId: string }) =>
  (await WorkflowRun.updateMany({ ...which, status: "waiting" }, { status: "failed", error: "Stopped by hand", endedAt: new Date() })).modifiedCount;

export const noNumber = (text: string) => (text ? `"${text}" is not a full phone number` : "There was no number for the party");

/** The contact a run is about. Someone new becomes a contact only when a box needs it. */
type Party = { known: ContactDoc | null; need: () => Promise<ContactDoc> };

async function partyOf(run: WorkflowRunDoc, text: string, deps: Deps): Promise<Party> {
  const number = run.contactId ? "" : run.phone ?? fill(text, run.data, { fields: () => ({}), now: deps.now }).trim();
  const phone = phoneFrom(number);
  const party: Party = {
    known: run.contactId ? await Contact.findById(run.contactId) : phone ? await Contact.findOne({ phone }) : null,
    async need() {
      if (!party.known) {
        if (!phone) throw new Error(run.contactId ? "The contact was deleted" : noNumber(number));
        party.known = await findOrCreateContact({ phone, waUserId: null, name: nameIn(run.data) });
      }
      if (!run.contactId) await WorkflowRun.updateOne({ _id: run._id }, { contactId: run.contactId = party.known._id });
      return party.known;
    },
  };
  if (party.known) await party.need();
  return party;
}

/** A sheet's heading may be "Name". */
const nameIn = (data: Record<string, string>) => Object.entries(data).find(([key]) => key.toLowerCase() === "name")?.[1].trim() || null;

/** Set by a "Wait" box. */
type Pause = { until: Date | null; next?: string };
type Run = { run: WorkflowRunDoc; vars: Record<string, string>; /** No more tries after this one. */ last: boolean; party: Party; steps: RunStep[]; keep: (change: object) => PromiseLike<unknown>; pause: Pause };

function portsFor({ run, vars, last, party, steps, keep, pause }: Run, deps: Deps): Ports {
  const { workflowId } = run;
  const did = (text: string, message?: string) => Object.assign(steps.at(-1)!, { text, ...(message ? { message } : {}) });
  return {
    fields: () => (party.known ? fieldsOf(party.known) : {}),
    now: deps.now,
    nextNumber,
    ...NOT_IN_WORKFLOWS,
    async saveContact(field, value) {
      const contact = await party.need();
      await saveValue(contact, field, value, deps.now());
      did(`${field} = ${value || "(empty)"}`);
      await tell("contact.changed", contactData(contact), { quiet: true });
    },
    async addSheetRow(row) {
      await SheetRow.create(row);
      did(`Row for "${row.tab}": ${row.cells.map((c) => c.value || "(empty)").join(", ")}`);
    },
    async alert(alert) {
      await alertTeam(alert, party.known, { workflowId }, deps);
      did(alert.text);
    },
    async sendTemplate({ templateId, to, values: texts, fileId }) {
      const template = await Template.findById(templateId);
      if (template?.status !== "Approved" || template.unsupported) return "Meta has not approved the template, or has stopped it";
      if (!deps.sender.ready) return "WhatsApp sending is not connected yet";
      let contact: ContactDoc;
      if (to) {
        const phone = phoneFrom(to);
        if (!phone) return noNumber(to);
        contact = await findOrCreateContact({ phone, waUserId: null, name: null });
      } else {
        try { contact = await party.need(); } catch (e) { return (e as Error).message; }
      }
      if (template.category !== "UTILITY" && contact.optedOut) return "They asked for no offers";
      const { values, missing } = valuesFrom(template.content, texts);
      if (missing) return missing;
      const later = (e: unknown) => !last && whatNext(e) !== "failed";
      let header = null;
      const file = fileId ?? template.fileId;
      try { if (file && MEDIA_HEADERS.includes(template.content.header.kind)) header = await headerOnce(String(file), deps); } catch (e) {
        const reason = `The picture or file could not be sent. ${e instanceof Error ? e.message : ""}`;
        if (later(e)) throw new TryLater(reason);
        return reason;
      }
      const { message, error } = await sendTemplate(contact, template, values, header, { workflowId }, deps);
      if (!error) { did(`${template.name} to ${contact.name || (contact.phone ? `+${contact.phone}` : "the party")}`, message.text); return null; }
      if (!later(error)) return message.error!;
      // It will go out later, so this try does not belong in the chat.
      await message.deleteOne();
      throw new TryLater(message.error!);
    },
    async waitUntil(at, next) {
      Object.assign(pause, { until: at, next });
      return true;
    },
    async readSheet(id, tab, take) {
      if (!deps.sheets) throw new Error(NO_SHEETS);
      try { return await sharedRows(deps.sheets, id, tab, deps.now(), take); } catch (e) { throw last ? e : new TryLater((e as Error).message); }
    },
    async eachRow(rows, next) {
      // A second try after the server stopped must not start them again.
      if (next && !(await WorkflowRun.exists({ from: run._id }))) {
        await addRuns(workflowId, rows.map(({ words, phone }) => ({ data: { ...run.data, ...words }, vars: { ...vars, ...words }, contactId: phone === null ? run.contactId : null, phone: phone ?? run.phone, boxId: next, from: run._id })));
      }
      return null;
    },
    async eachParty(which, next) {
      let count = 0;
      // One start at a time, so that two of them never take the same party.
      await inOrder(`workflow ${workflowId}`, async () => {
        // A second try after the server stopped must not start them again.
        if ((count = await WorkflowRun.countDocuments({ from: run._id }))) return;
        const parties = await nextParties(which, workflowId, deps.now());
        count = parties.length;
        if (next && count) await addRuns(workflowId, parties.map((contactId) => ({ data: run.data, vars, contactId, boxId: next, from: run._id })));
      });
      return { count, here: false };
    },
    async call(request, connectionId) {
      const { text, error, later } = await callAs(connectionId, request, deps);
      // Only a call that changes nothing is made again by itself.
      if (error && later && !last && request.method === "GET") throw new TryLater(error);
      return { text, error };
    },
    log: {
      async at(box, vars) {
        steps.push({ boxId: box.id, title: boxTitle(box), text: "" });
        await keep({ boxId: box.id, vars, steps, triedAt: deps.now() });
      },
      did,
    },
  };
}

/** WhatsApp keeps an uploaded file for 30 days and for one number, so many runs can share one upload. */
const uploads = new Map<string, { waId: string; until: number }>();
export async function headerOnce(fileId: string, deps: Deps) {
  const key = `${deps.phoneNumberId} ${fileId}`;
  const known = uploads.get(key);
  const now = deps.now().getTime();
  const header = await headerFor(new Types.ObjectId(fileId), known && known.until > now ? known.waId : null, deps);
  uploads.set(key, known && known.waId === header.waId ? known : { waId: header.waId, until: now + 20 * 24 * 3600_000 });
  return header;
}
