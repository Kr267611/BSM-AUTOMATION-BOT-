import { COMPLAINT_FIELDS, ENGAGEMENT, type ComplaintField, type Flow } from "../../../shared/flow.ts";
import { pickNext } from "./pick.ts";
import { notHere, numbered, resumeFlow, startFlow, type Input, type Out, type Ports, type State } from "./run.ts";

export type TestEvent = { kind: "bot"; text: string; options?: Out["options"] } | { kind: "note"; text: string };

/** One step on the test phone. Runs the real engine, but only reports what would have happened. */
export async function testStep(body: {
  flow: Flow; state: State | null; contact: Record<string, string>; input: Input; firstOfDay: boolean;
}): Promise<{ state: State | null; contact: Record<string, string>; events: TestEvent[] }> {
  const { flow, input } = body;
  const events: TestEvent[] = [];
  const contact = { ...body.contact };
  const note = (text: string) => { events.push({ kind: "note", text }); };

  const ports: Ports = {
    fields: () => contact,
    now: () => new Date(),
    send: async (out) => { events.push({ kind: "bot", ...out }); },
    saveContact: async (field, value) => {
      if (field === "engagement" && !ENGAGEMENT.some((e) => e === value)) return note(`Would not save engagement: "${value}" is not Hot, Warm, Cold or Stop.`);
      contact[field] = value;
      note(`Would save on the contact: ${field} = ${value || "(empty)"}${field === "engagement" && value === "Stop" ? ". No more marketing messages." : ""}`);
    },
    nextNumber: async () => 1,
    addSheetRow: async (row) => note(`Would add a row to "${row.tab}": ${row.cells.map((c) => `${c.header} = ${c.value || "(empty)"}`).join(", ")}`),
    alert: async (a) => note(`Would alert ${a.userIds.length} ${a.userIds.length === 1 ? "person" : "people"}: ${a.text}`),
    handover: async () => note("Would hand the chat over to the team. The bot stops here."),
    addComplaint: async ({ prefix, digits, ...c }) => {
      const no = numbered(prefix, digits, 1);
      const filled = Object.entries(c).filter(([, v]) => v).map(([f, v]) => `${COMPLAINT_FIELDS[f as ComplaintField]} = ${v}`);
      note(`Would register complaint ${no}: ${filled.join(", ") || "(empty)"}`);
      return no;
    },
    sendTemplate: notHere,
  };

  let state: State | null = null;
  if (input.kind === "noInput") {
    if (body.state) state = await resumeFlow(flow, body.state, input, ports);
  } else {
    const next = pickNext([{ id: "this", flow }], body.state && { botId: "this", state: body.state }, input, { firstOfDay: body.firstOfDay, handedOver: false });
    if (next.kind === "none") {
      note("No start word matches, so the bot stays silent.");
      return { state, contact, events };
    }
    if (next.kind === "start") state = await startFlow(flow, next.output, input.text, ports);
    else state = await resumeFlow(flow, body.state!, input, ports);
  }
  if (!state) note("The bot has finished.");
  return { state, contact, events };
}
