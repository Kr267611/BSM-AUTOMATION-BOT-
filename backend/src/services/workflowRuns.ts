/** Works off the runs of workflows. Each box is noted before it starts, so that a new try goes on where the last one stopped and repeats nothing. */
import { Types } from "mongoose";
import type { RunStep } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { boxTitle } from "../../../shared/flow.ts";
import { MEDIA_HEADERS } from "../../../shared/template.ts";
import { fill, notHere, runWorkflow, type Ports } from "../engine/run.ts";
import { Contact, SheetRow, Template, Workflow, WorkflowRun, type ContactDoc, type WorkflowRunDoc } from "../models.ts";
import { whatNext } from "../whatsapp/graph.ts";
import { alertTeam } from "./alerts.ts";
import { headerFor, sendTemplate } from "./campaigns.ts";
import { nextNumber } from "./complaints.ts";
import { fieldsOf, findOrCreateContact, setField } from "./contacts.ts";
import type { Deps } from "./conversation.ts";
import { contactData, tell } from "./hooks.ts";
import { valuesFrom } from "./templates.ts";
import { triggerOf } from "./workflows.ts";

const MAX_TRIES = 5;
/** A box that has not ended by then belonged to a server that stopped. */
const LOST_MS = 3 * 60_000;
const AT_ONCE = 10;

/** WhatsApp may take the message a little later. */
class TryLater extends Error {}

export async function runWorkflows(deps: Deps, stop: () => boolean = () => false) {
  const lost = new Date(deps.now().getTime() - LOST_MS);
  await WorkflowRun.updateMany({ status: "running", triedAt: { $lt: lost } }, { status: "failed", error: "The server stopped in the middle of this run. A message may have gone out, so nothing was repeated" });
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
    const party = await partyOf(run, triggerOf(workflow.flow).party, deps);
    const ports = portsFor({ workflowId: workflow._id, last: run.tries >= MAX_TRIES, party, steps, keep }, deps);
    await runWorkflow(workflow.flow, run.boxId, vars, ports);
    await keep({ status: "done", boxId: null, vars, steps, error: null });
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (steps.length && !steps.at(-1)!.text) steps.at(-1)!.text = error;
    // Longer each time: 1, 2, 4 and 8 minutes.
    await keep(e instanceof TryLater ? { status: "waiting", steps, error, nextTryAt: new Date(deps.now().getTime() + 30_000 * 2 ** run.tries) } : { status: "failed", steps, error });
  }
}

export const noNumber = (text: string) => (text ? `"${text}" is not a full phone number` : "There was no number for the party");

/** The contact a run is about. Someone new becomes a contact only when a box needs it. */
type Party = { known: ContactDoc | null; need: () => Promise<ContactDoc> };

async function partyOf(run: WorkflowRunDoc, text: string, deps: Deps): Promise<Party> {
  const number = run.contactId ? "" : fill(text, run.data, { fields: () => ({}), now: deps.now }).trim();
  const phone = phoneFrom(number);
  const party: Party = {
    known: run.contactId ? await Contact.findById(run.contactId) : phone ? await Contact.findOne({ phone }) : null,
    async need() {
      if (!party.known) {
        if (!phone) throw new Error(run.contactId ? "The contact was deleted" : noNumber(number));
        party.known = await findOrCreateContact({ phone, waUserId: null, name: run.data.name?.trim() || null });
      }
      if (!run.contactId) await WorkflowRun.updateOne({ _id: run._id }, { contactId: run.contactId = party.known._id });
      return party.known;
    },
  };
  if (party.known) await party.need();
  return party;
}

type Run = { workflowId: Types.ObjectId; /** No more tries after this one. */ last: boolean; party: Party; steps: RunStep[]; keep: (change: object) => PromiseLike<unknown> };

function portsFor({ workflowId, last, party, steps, keep }: Run, deps: Deps): Ports {
  const did = (text: string, message?: string) => Object.assign(steps.at(-1)!, { text, ...(message ? { message } : {}) });
  return {
    fields: () => (party.known ? fieldsOf(party.known) : {}),
    now: deps.now,
    nextNumber,
    send: notHere, handover: notHere, addComplaint: notHere,
    async saveContact(field, value) {
      const contact = await party.need();
      setField(contact, field, value, deps.now());
      await contact.save();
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
      try { if (fileId && MEDIA_HEADERS.includes(template.content.header.kind)) header = await headerOnce(fileId, deps); } catch (e) {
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
    log: {
      async at(box, vars) {
        steps.push({ boxId: box.id, title: boxTitle(box), text: "" });
        await keep({ boxId: box.id, vars, steps, triedAt: deps.now() });
      },
      did,
    },
  };
}

/** WhatsApp keeps an uploaded file for 30 days, so many runs can share one upload. */
const uploads = new Map<string, { waId: string; until: number }>();
async function headerOnce(fileId: string, deps: Deps) {
  const known = uploads.get(fileId);
  const now = deps.now().getTime();
  const header = await headerFor(new Types.ObjectId(fileId), known && known.until > now ? known.waId : null, deps);
  uploads.set(fileId, known && known.waId === header.waId ? known : { waId: header.waId, until: now + 20 * 24 * 3600_000 });
  return header;
}
