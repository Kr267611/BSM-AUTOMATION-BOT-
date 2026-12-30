/** What Meta tells about a token and its app, and the switch that makes messages come in. */
import type { FoundNumber } from "../../../shared/connection.ts";
import { graph, type GraphConfig } from "./graph.ts";

const OBJECT = "whatsapp_business_account";
const NEEDED = ["whatsapp_business_management", "whatsapp_business_messaging"];
/** Meta's own app on accounts with a test number. It shows the messages in Meta's dashboard and answers nobody. */
const META_OWN = /^WA DevX Webhook Events\b/;

type Token = { expires_at?: number; scopes?: string[]; granular_scopes?: { scope: string; target_ids?: string[] }[] };
type Subscription = { object: string; callback_url?: string; active?: boolean; fields?: (string | { name: string })[] };
type Subscribed = { whatsapp_business_api_data?: { id: string; name?: string }; override_callback_uri?: string };

/** `goesTo`: the address that gets the messages now. `others`: apps that get the messages of this account too. */
export type Receiving = { on: boolean; goesTo: string | null; others: string[] };

export function metaSetup(config: GraphConfig, appSecret: string) {
  const call = graph(config);
  /** Some questions are for the app itself, not for the person or robot behind the token. */
  const app = async () => {
    const { id } = await call<{ id: string }>("GET", "app");
    return { id, call: graph({ ...config, token: `${id}|${appSecret}` }) };
  };
  const token = async () => (await (await app()).call<{ data: Token }>("GET", "debug_token", { query: { input_token: config.token } })).data;

  return {
    /** When the token ends, and which rights it lacks. */
    async token(): Promise<{ ends: Date | null; lacks: string[] }> {
      const { expires_at, scopes } = await token();
      return { ends: expires_at ? new Date(expires_at * 1000) : null, lacks: scopes ? NEEDED.filter((s) => !scopes.includes(s)) : [] };
    },
    /** The numbers that the token may use. Empty when Meta does not name its accounts, as for a token that may use all of them. */
    async numbers(): Promise<FoundNumber[]> {
      const { granular_scopes = [] } = await token();
      const accounts = [...new Set(granular_scopes.filter((s) => NEEDED.includes(s.scope)).flatMap((s) => s.target_ids ?? []))];
      const asked = await Promise.allSettled(accounts.map(async (businessId) => {
        const { data } = await call<{ data: { id: string; display_phone_number?: string; verified_name?: string }[] }>("GET", `${businessId}/phone_numbers`, { query: { fields: "id,display_phone_number,verified_name", limit: "100" } });
        return data.map((n) => ({ businessId, phoneNumberId: n.id, phone: n.display_phone_number ?? "", name: n.verified_name ?? "" }));
      }));
      const failed = asked.find((a) => a.status === "rejected");
      if (failed && asked.every((a) => a.status === "rejected")) throw failed.reason;
      return asked.flatMap((a) => (a.status === "fulfilled" ? a.value : []));
    },
    async receiving(businessId: string, address: string): Promise<Receiving> {
      const { id, call: asApp } = await app();
      const [subscriptions, apps] = await Promise.all([asApp<{ data: Subscription[] }>("GET", `${id}/subscriptions`), call<{ data: Subscribed[] }>("GET", `${businessId}/subscribed_apps`)]);
      const ours = subscriptions.data.find((s) => s.object === OBJECT);
      const here = apps.data.find((a) => a.whatsapp_business_api_data?.id === id);
      const goesTo = here?.override_callback_uri || ours?.callback_url || null;
      const messages = ours?.fields?.some((f) => (typeof f === "string" ? f : f.name) === "messages") ?? false;
      return {
        on: !!here && goesTo === address && messages && ours?.active !== false, goesTo,
        others: apps.data.filter((a) => a !== here).map((a) => a.whatsapp_business_api_data?.name || "Another app").filter((name) => !META_OWN.test(name)),
      };
    },
    /** Meta calls the address at once, and refuses it when the verify token does not come back. */
    async receive(businessId: string, address: string, verifyToken: string) {
      const { id, call: asApp } = await app();
      await asApp("POST", `${id}/subscriptions`, { json: { object: OBJECT, callback_url: address, verify_token: verifyToken, fields: ["messages"] }, seconds: 30 });
      await call("POST", `${businessId}/subscribed_apps`);
    },
  };
}
