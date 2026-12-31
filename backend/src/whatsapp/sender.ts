import { LIMITS } from "../../../shared/flow.ts";
import type { Out } from "../engine/run.ts";
import { graph, MetaError, type MetaConfig } from "./graph.ts";

export type Recipient = { phone: string | null; waUserId: string | null };
export type FileKind = "image" | "video" | "audio" | "document";
export type TemplateSend = { name: string; language: { code: string }; components: object[] };
/** Text with or without buttons, a template, or a file that is already at WhatsApp. */
export type Content = Out | { template: TemplateSend } | { file: { kind: FileKind; waId: string; caption: string; name: string } };

export interface Sender {
  /** False when no WhatsApp connection is set up. */
  ready: boolean;
  /** Returns WhatsApp's ID for the message. Throws with a readable reason. */
  send(to: Recipient, content: Content): Promise<{ id: string }>;
}

export const NO_WHATSAPP = "WhatsApp is not connected yet. Open Automations, then Connections";

export const noSender: Sender = {
  ready: false,
  // Meta's number for "no access": it stops a whole campaign, not just one message.
  send: async () => { throw new MetaError(NO_WHATSAPP, 0); },
};

export function metaSender(config: MetaConfig): Sender {
  const call = graph(config);
  return {
    ready: true,
    async send(to, content) {
      const reply = await call<{ messages?: { id: string }[] }>("POST", `${config.phoneNumberId}/messages`, {
        json: { messaging_product: "whatsapp", recipient_type: "individual", ...(to.phone ? { to: to.phone } : { recipient: to.waUserId }), ...payload(content) },
      });
      const id = reply.messages?.[0]?.id;
      if (!id) throw new MetaError("WhatsApp did not confirm the message", null);
      return { id };
    },
  };
}

function payload(content: Content) {
  if ("template" in content) return { type: "template", template: content.template };
  if ("file" in content) {
    const { kind, waId, caption, name } = content.file;
    return { type: kind, [kind]: { id: waId, ...(caption && kind !== "audio" ? { caption } : {}), ...(kind === "document" ? { filename: name } : {}) } };
  }
  const options = content.options ?? [];
  if (!options.length) return { type: "text", text: { body: content.text.slice(0, LIMITS.text), preview_url: true } };
  const body = { text: content.text.slice(0, LIMITS.textWithOptions) };
  return {
    type: "interactive",
    interactive: options.length <= LIMITS.buttons
      ? { type: "button", body, action: { buttons: options.map((o) => ({ type: "reply", reply: { id: o.id, title: o.label } })) } }
      : { type: "list", body, action: { button: "Choose", sections: [{ title: "Your choice", rows: options.map((o) => ({ id: o.id, title: o.label })) }] } },
  };
}
