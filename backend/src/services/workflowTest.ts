import type { RunStep } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { boxTitle, type Flow } from "../../../shared/flow.ts";
import { plainText } from "../../../shared/template.ts";
import { fill, NOT_IN_WORKFLOWS, runWorkflow, wordsText, type Ports } from "../engine/run.ts";
import { Contact, Template, type ContactDoc } from "../models.ts";
import { nextParties } from "./audience.ts";
import { shownUrl } from "./callOut.ts";
import { callAs } from "./connections.ts";
import { fieldsOf } from "./contacts.ts";
import type { Deps } from "./conversation.ts";
import { valuesFrom } from "./templates.ts";
import { NO_SHEETS, noNumber } from "./workflowRuns.ts";
import { triggerOf } from "./workflows.ts";

/**
 * Runs a drawing with the given data, and only tells what would have happened. A party who is known counts with their own fields.
 * `mayRead`: whether sheets and other programs are really read. Whoever may only look at workflows must not reach them with a drawing of their own.
 */
export async function testWorkflow(flow: Flow, data: Record<string, string>, mayRead: boolean, deps: Deps): Promise<{ steps: RunStep[]; error: string | null }> {
  const steps: RunStep[] = [];
  const did = (text: string, message?: string) => Object.assign(steps.at(-1)!, { text, ...(message ? { message } : {}) });
  const { now } = deps;
  const { on, party: partyText } = triggerOf(flow);
  const partyOf = async (number: string) => {
    const phone = phoneFrom(number);
    const contact: ContactDoc | null = phone ? await Contact.findOne({ phone }) : null;
    return { number, phone, contact, fields: { ...(phone ? { phone } : {}), ...(contact ? fieldsOf(contact) : {}) } as Record<string, string> };
  };
  let party = await partyOf(on === "webhook" ? fill(partyText, data, { fields: () => ({}), now }).trim() : data.phone ?? "");

  const ports: Ports = {
    fields: () => party.fields, now, ...NOT_IN_WORKFLOWS,
    nextNumber: async () => 1,
    async saveContact(field, value) {
      if (!party.phone) throw new Error(noNumber(party.number));
      party.fields[field] = value;
      did(`Would save on the contact: ${field} = ${value || "(empty)"}`);
    },
    addSheetRow: async (row) => { did(`Would add a row to "${row.tab}": ${row.cells.map((c) => `${c.header} = ${c.value || "(empty)"}`).join(", ")}`); },
    alert: async ({ userIds, text }) => { did(`Would alert ${userIds.length} ${userIds.length === 1 ? "person" : "people"}: ${text}`); },
    async sendTemplate({ templateId, to, values: texts }) {
      const template = templateId ? await Template.findById(templateId) : null;
      if (!template) return "No template is chosen";
      const receiver = to ? phoneFrom(to) : party.phone;
      if (!receiver) return noNumber(to || party.number);
      const known = to ? await Contact.findOne({ phone: receiver }) : party.contact;
      if (template.category !== "UTILITY" && known?.optedOut) return "They asked for no offers";
      const { values, missing } = valuesFrom(template.content, texts);
      if (missing) return missing;
      did(`Would send ${template.name} to ${known?.name || `+${receiver}`}`, plainText(template.content, values));
      return null;
    },
    async waitUntil() {
      did(`Would wait. ${steps.at(-1)!.text}`);
      return false;
    },
    async readSheet(id, tab) {
      if (!mayRead) throw new Error("Only people who may change workflows can test with a Google Sheet");
      if (!deps.sheets) throw new Error(NO_SHEETS);
      return deps.sheets.rows(id, tab);
    },
    async eachRow(rows) {
      const first = rows[0]!;
      if (first.phone !== null) party = await partyOf(first.phone);
      did(`${rows.length === 1 ? "1 row fits" : `${rows.length} rows fit, and each would get its own run`}. This test goes on with row ${first.no}: ${wordsText(first.words)}`);
      return first;
    },
    async eachParty(which) {
      if (!mayRead) throw new Error("Only people who may change workflows can test with real parties");
      const parties = await nextParties(which, null, now());
      const first = parties.length ? await Contact.findById(parties[0]) : null;
      if (first) {
        party = await partyOf(first.phone ?? "");
        did(`${parties.length === 1 ? "1 party fits" : `${parties.length} parties fit, and each would get their own run`}. This test goes on with ${first.name || `+${first.phone}`}`);
      }
      return { count: parties.length, here: true };
    },
    async call(request, connectionId) {
      if (request.method === "GET" && mayRead) return callAs(connectionId, request, deps);
      did(`Would call ${shownUrl(request.url)}${request.body ? ` with ${request.body.slice(0, 300)}` : ""}`);
      return { error: null, text: null };
    },
    log: { at: async (box) => { steps.push({ boxId: box.id, title: boxTitle(box), text: "" }); }, did },
  };
  try {
    await runWorkflow(flow, null, { ...data }, ports);
    return { steps, error: null };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    if (steps.length && !steps.at(-1)!.text) steps.at(-1)!.text = error;
    return { steps, error };
  }
}
