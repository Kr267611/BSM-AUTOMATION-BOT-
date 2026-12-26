/** The WhatsApp account behind the number: its templates, files and health. */
import type { NumberHealth } from "../../../shared/api.ts";
import { graph, MetaError, type MetaConfig } from "./graph.ts";

export type Upload = { name: string; mime: string; data: Buffer };
/** A template as Meta describes it. */
export type MetaTemplate = {
  id: string; name: string; language: string; status: string; category: string; parameter_format?: string; rejected_reason?: string;
  components: { type: string; format?: string; text?: string; example?: Record<string, unknown>; buttons?: { type: string; text?: string; url?: string; phone_number?: string; example?: unknown }[] }[];
};

export interface Account {
  /** False without the WhatsApp Business account's ID: then there are no templates. */
  hasTemplates: boolean;
  templates(): Promise<MetaTemplate[]>;
  /** With an ID, changes the template that Meta turned down. */
  submit(id: string | null, template: { name: string; language: string; category: string; components: object[] }): Promise<{ id: string; status: string }>;
  removeTemplate(id: string, name: string): Promise<void>;
  /** The heading's picture for Meta's check. Not usable for sending. */
  sample(file: Upload): Promise<string>;
  /** Puts a file at WhatsApp, to be sent within 30 days. */
  upload(file: Upload): Promise<string>;
  download(waId: string): Promise<{ data: Buffer; mime: string }>;
  health(): Promise<NumberHealth>;
}

const MAX_FILE = 16 * 1024 * 1024;

export function metaAccount(config: MetaConfig & { businessId: string }): Account {
  const call = graph(config);
  const { businessId, phoneNumberId, fetchFn = fetch } = config;
  return {
    hasTemplates: !!businessId,
    async templates() {
      const all: MetaTemplate[] = [];
      let after = "";
      do {
        const page = await call<{ data: MetaTemplate[]; paging?: { next?: string; cursors?: { after?: string } } }>("GET", `${businessId}/message_templates`, {
          query: { fields: "id,name,language,status,category,parameter_format,rejected_reason,components", limit: "100", ...(after ? { after } : {}) },
        });
        all.push(...page.data);
        after = page.paging?.next ? page.paging.cursors?.after ?? "" : "";
      } while (after);
      return all;
    },
    async submit(id, { name, language, category, components }) {
      if (id) {
        await call("POST", id, { json: { category, components } });
        return { id, status: "PENDING" };
      }
      return call<{ id: string; status: string }>("POST", `${businessId}/message_templates`, { json: { name, language, category, components } });
    },
    async removeTemplate(id, name) { await call("DELETE", `${businessId}/message_templates`, { query: { hsm_id: id, name } }); },
    async sample({ name, mime, data }) {
      const app = await call<{ id: string }>("GET", "app");
      const session = await call<{ id: string }>("POST", `${app.id}/uploads`, { query: { file_name: name || "sample", file_length: String(data.length), file_type: mime } });
      const { h } = await call<{ h: string }>("POST", session.id, { body: new Uint8Array(data), headers: { authorization: `OAuth ${config.token}`, file_offset: "0" }, seconds: 60 });
      return h;
    },
    async upload({ name, mime, data }) {
      const form = new FormData();
      form.set("messaging_product", "whatsapp");
      form.set("type", mime);
      form.set("file", new Blob([new Uint8Array(data)], { type: mime }), name || "file");
      return (await call<{ id: string }>("POST", `${phoneNumberId}/media`, { body: form, seconds: 60 })).id;
    },
    async download(waId) {
      const { url, mime_type } = await call<{ url: string; mime_type: string }>("GET", encodeURIComponent(waId));
      const res = await fetchFn(url, { headers: { authorization: `Bearer ${config.token}` }, signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new MetaError("WhatsApp no longer has this file", null);
      if (Number(res.headers.get("content-length") ?? 0) > MAX_FILE) throw new MetaError("This file is too large to open here", null);
      return { data: Buffer.from(await res.arrayBuffer()), mime: mime_type };
    },
    async health() {
      const n = await call<{ display_phone_number?: string; verified_name?: string; quality_rating?: string; status?: string }>("GET", phoneNumberId, { query: { fields: "display_phone_number,verified_name,quality_rating,status" } });
      // Asked for separately: Meta refuses the whole call when it does not know a field.
      const tier = await call<{ messaging_limit_tier?: string }>("GET", phoneNumberId, { query: { fields: "messaging_limit_tier" } }).catch(() => null);
      const limit = /^TIER_(.+)$/.exec(tier?.messaging_limit_tier ?? "")?.[1] ?? null;
      return { phone: n.display_phone_number ?? "", name: n.verified_name ?? "", quality: n.quality_rating ?? "UNKNOWN", status: n.status ?? "UNKNOWN", limit };
    },
  };
}
