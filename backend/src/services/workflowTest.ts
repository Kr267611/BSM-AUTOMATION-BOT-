import type { RunStep } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { boxTitle, type Flow } from "../../../shared/flow.ts";
import { plainText } from "../../../shared/template.ts";
import { fill, notHere, runWorkflow, type Ports } from "../engine/run.ts";
import { Contact, Template } from "../models.ts";
import { fieldsOf } from "./contacts.ts";
import { valuesFrom } from "./templates.ts";
import { noNumber } from "./workflowRuns.ts";
import { triggerOf } from "./workflows.ts";

/** Runs a drawing with the given data, and only tells what would have happened. A party who is known counts with their own fields. */
export async function testWorkflow(flow: Flow, data: Record<string, string>): Promise<{ steps: RunStep[]; error: string | null }> {
  const steps: RunStep[] = [];
  const did = (text: string, message?: string) => Object.assign(steps.at(-1)!, { text, ...(message ? { message } : {}) });
  const now = () => new Date();
  const { on, party } = triggerOf(flow);
  const number = on === "webhook" ? fill(party, data, { fields: () => ({}), now }).trim() : data.phone ?? "";
  const phone = phoneFrom(number);
  const contact = phone ? await Contact.findOne({ phone }) : null;
  const fields: Record<string, string> = { ...(phone ? { phone } : {}), ...(contact ? fieldsOf(contact) : {}) };

  const ports: Ports = {
    fields: () => fields, now, send: notHere, handover: notHere, addComplaint: notHere,
    nextNumber: async () => 1,
    async saveContact(field, value) {
      if (!phone) throw new Error(noNumber(number));
      fields[field] = value;
      did(`Would save on the contact: ${field} = ${value || "(empty)"}`);
    },
    addSheetRow: async (row) => { did(`Would add a row to "${row.tab}": ${row.cells.map((c) => `${c.header} = ${c.value || "(empty)"}`).join(", ")}`); },
    alert: async ({ userIds, text }) => { did(`Would alert ${userIds.length} ${userIds.length === 1 ? "person" : "people"}: ${text}`); },
    async sendTemplate({ templateId, to, values: texts }) {
      const template = templateId ? await Template.findById(templateId) : null;
      if (!template) return "No template is chosen";
      const receiver = to ? phoneFrom(to) : phone;
      if (!receiver) return noNumber(to || number);
      const known = to ? await Contact.findOne({ phone: receiver }) : contact;
      if (template.category !== "UTILITY" && known?.optedOut) return "They asked for no offers";
      const { values, missing } = valuesFrom(template.content, texts);
      if (missing) return missing;
      did(`Would send ${template.name} to ${known?.name || `+${receiver}`}`, plainText(template.content, values));
      return null;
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
