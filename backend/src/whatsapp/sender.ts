import { LIMITS } from "../../../shared/flow.ts";
import type { Out } from "../engine/run.ts";

export type Recipient = { phone: string | null; waUserId: string | null };

export interface Sender {
  /** False when no WhatsApp connection is set up. */
  ready: boolean;
  /** Returns WhatsApp's ID for the message. Throws with a readable reason. */
  send(to: Recipient, out: Out): Promise<{ id: string }>;
}

export const noSender: Sender = {
  ready: false,
  send: async () => { throw new Error("Sending is not set up: add the Meta connection in the server settings"); },
};

export function metaSender(config: { token: string; phoneNumberId: string; version: string; baseUrl?: string; fetchFn?: typeof fetch }): Sender {
  const { token, phoneNumberId, version, baseUrl = "https://graph.facebook.com", fetchFn = fetch } = config;
  return {
    ready: true,
    async send(to, out) {
      const res = await fetchFn(`${baseUrl}/${version}/${phoneNumberId}/messages`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          ...(to.phone ? { to: to.phone } : { recipient: to.waUserId }),
          ...content(out),
        }),
        signal: AbortSignal.timeout(15_000),
      });
      const reply = await res.json().catch(() => null) as MetaReply | null;
      const id = reply?.messages?.[0]?.id;
      if (!res.ok || !id) {
        const e = reply?.error;
        throw new Error([e?.message ?? `WhatsApp answered ${res.status}`, e?.error_data?.details].filter(Boolean).join(": "));
      }
      return { id };
    },
  };
}

type MetaReply = { messages?: { id: string }[]; error?: { message?: string; error_data?: { details?: string } } };

function content(out: Out) {
  const options = out.options ?? [];
  if (!options.length) return { type: "text", text: { body: out.text.slice(0, LIMITS.text), preview_url: true } };
  const body = { text: out.text.slice(0, LIMITS.textWithOptions) };
  return {
    type: "interactive",
    interactive: options.length <= LIMITS.buttons
      ? { type: "button", body, action: { buttons: options.map((o) => ({ type: "reply", reply: { id: o.id, title: o.label } })) } }
      : { type: "list", body, action: { button: "Choose", sections: [{ rows: options.map((o) => ({ id: o.id, title: o.label })) }] } },
  };
}
