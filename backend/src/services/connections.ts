/** Accounts in other programs: tested, locked away, and put to work at once. */
import { createHmac } from "node:crypto";
import type { FlattenMaps, Types } from "mongoose";
import { CONNECTIONS, ONE_ONLY, type ConnectionKind, type ConnectionList, type ConnectionName, type ConnectionRow, type FoundNumber, type KeyPlace } from "../../../shared/connection.ts";
import type { Flow, FlowKind } from "../../../shared/flow.ts";
import type { Env } from "../env.ts";
import { HttpError } from "../http.ts";
import { Bot, Campaign, Connection, Workflow, type ConnectionDoc, type ConnectionFields } from "../models.ts";
import { metaAccount } from "../whatsapp/account.ts";
import { graph } from "../whatsapp/graph.ts";
import { metaSender, noSender } from "../whatsapp/sender.ts";
import { metaSetup } from "../whatsapp/setup.ts";
import { callOut, tryCall, type CallRequest } from "./callOut.ts";
import type { Deps } from "./conversation.ts";
import type { Keys, Lock } from "./lock.ts";
import { googleAccount } from "./sheets.ts";
import { syncTemplates } from "./templates.ts";

export type ConnectionInput = { name: string } & (
  | { kind: "whatsapp"; phoneNumberId: string; businessId: string; token: string; appSecret: string }
  | { kind: "google"; json: string }
  /** `field`: the name of the header, of the user, or of the word in the address. `anyway`: keep it although the test failed. */
  | { kind: "key"; site: string; place: KeyPlace; field: string; key: string; testUrl: string; anyway: boolean }
);
type Details = Record<string, string>;
type Saved = Pick<ConnectionFields, "kind" | "details" | "locked">;

const reasonOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const boundTo = (kind: ConnectionKind, details: Details) => `${kind} ${details.site ?? ""}`;

function lockOf(deps: Deps): Lock {
  if (!deps.lock) throw new HttpError(409, "The server cannot keep keys yet: set CONNECTIONS_KEY in its settings and restart it.");
  return deps.lock;
}
const keysOf = (c: Saved, deps: Deps): Keys => lockOf(deps).open(c.locked, boundTo(c.kind, c.details));

/** Puts the saved WhatsApp and Google accounts to work. A kind that is not saved here comes from the server's settings. */
export async function useConnections(env: Env, deps: Deps) {
  const saved = await Connection.find({ kind: { $in: ONE_ONLY } });
  const open = async (kind: ConnectionKind) => {
    const c = saved.find((x) => x.kind === kind);
    if (!c) return null;
    try { return { ...c.details, ...keysOf(c, deps) } as Record<string, string>; } catch (e) {
      await Connection.updateOne({ _id: c._id }, { state: "failed", error: reasonOf(e) });
      return {}; // Not the server's settings: they may name another number.
    }
  };
  const [whatsapp, google] = await Promise.all([open("whatsapp"), open("google")]);
  const w = whatsapp ?? { token: env.META_ACCESS_TOKEN, phoneNumberId: env.META_PHONE_NUMBER_ID, businessId: env.META_BUSINESS_ACCOUNT_ID, appSecret: env.META_APP_SECRET };
  const meta = w.token && w.phoneNumberId ? metaConfig(w, env) : null;
  deps.sender = meta ? metaSender(meta) : noSender;
  deps.account = meta && metaAccount(meta);
  deps.phoneNumberId = w.phoneNumberId || undefined;
  deps.appSecret = w.appSecret ?? "";
  const json = google ? google.json : env.GOOGLE_SERVICE_ACCOUNT_JSON;
  let sheets: ReturnType<typeof googleAccount> | null = null;
  try { sheets = json ? (deps.google ?? googleAccount)(json) : null; } catch (e) { console.error(google ? "Google connection:" : "GOOGLE_SERVICE_ACCOUNT_JSON:", reasonOf(e)); }
  deps.sheets = sheets?.client ?? null;
  deps.sheetsEmail = sheets?.email ?? null;
}

const metaConfig = (w: Record<string, string>, env: Env) => ({ token: w.token!, phoneNumberId: w.phoneNumberId!, businessId: w.businessId ?? "", version: env.META_API_VERSION, baseUrl: env.META_BASE_URL });

/** Says what was entered in place of the app secret, as far as its look tells. */
function wrongSecret(entered: string): string {
  const where = "In the Meta app, open App settings, then Basic, press Show next to App secret, and copy it whole.";
  if (/^\d{10,20}$/.test(entered)) return `This is the App ID, not the app secret. ${where}`;
  if (/^EAA/.test(entered)) return `This is an access token, not the app secret. ${where}`;
  if (!/^[0-9a-f]{32}$/i.test(entered)) return `This is not an app secret: that has 32 characters, digits and the letters a to f, and this has ${entered.length}. ${where}`;
  return "Check the app secret: it must come from the same app as the token.";
}
const NOTHING: { ends: Date | null; lacks: string[] } = { ends: null, lacks: [] };

/** Asks the other side whether the account works, and throws a reason that says what is wrong. Returns what it learned, or null when there was nothing to ask. */
async function check(c: { kind: ConnectionKind; details: Details; keys: Keys }, env: Env, deps: Deps): Promise<Details | null> {
  const { details, keys } = c;
  if (c.kind === "google") {
    const account = (deps.google ?? googleAccount)(keys.json!);
    await account.check();
    return { email: account.email };
  }
  if (c.kind === "whatsapp") {
    const config = metaConfig({ ...details, ...keys }, env);
    const ask = async <T extends object>(what: string, path: string, query: Record<string, string>) => {
      try { return await graph(config)<T>("GET", path, { query }); } catch (e) { throw new Error(`${what} WhatsApp said: ${reasonOf(e)}`); }
    };
    const number = await ask<{ display_phone_number?: string; verified_name?: string }>("Check the access token and the phone number ID.", config.phoneNumberId, { fields: "display_phone_number,verified_name" });
    await ask("Check the WhatsApp account ID, and that the token may manage that account.", `${config.businessId}/message_templates`, { fields: "id", limit: "1" });
    // Meta compares this proof with the secret of the app that made the token.
    if (keys.appSecret) await ask(wrongSecret(keys.appSecret), config.phoneNumberId, { fields: "id", appsecret_proof: createHmac("sha256", keys.appSecret).update(config.token).digest("hex") });
    // Only a help, so a refusal here changes nothing.
    const { ends, lacks } = keys.appSecret ? await metaSetup(config, keys.appSecret).token().catch(() => NOTHING) : NOTHING;
    if (lacks.length) throw new Error(`The token may not do enough. Make a new one in Meta and tick ${lacks.join(" and ")}`);
    return { phone: number.display_phone_number ?? "", business: number.verified_name ?? "", ends: ends?.toISOString() ?? "" };
  }
  if (!details.testUrl) return null;
  const { error } = await callWith({ kind: "key", details, keys }, { method: "GET", url: details.testUrl, headers: {}, body: null }, deps);
  if (error) throw new Error(error);
  return {};
}

function split(input: ConnectionInput): { details: Details; keys: Keys } {
  switch (input.kind) {
    case "whatsapp": return { details: { phoneNumberId: input.phoneNumberId, businessId: input.businessId }, keys: { token: input.token, appSecret: input.appSecret } };
    case "google": return { details: {}, keys: { json: input.json } };
    case "key": return { details: { site: input.site, place: input.place, field: input.place === "bearer" ? "" : input.field, testUrl: input.testUrl }, keys: { key: input.key } };
  }
}
/** What cannot be left empty. */
const NEEDED: Record<ConnectionKind, [key: string, name: string]> = { whatsapp: ["token", "access token"], google: ["json", "key file"], key: ["key", "key"] };

/** Tests the account and saves it. Without `id` it is a new one. Fields for keys that are empty keep what is saved. */
export async function saveConnection(id: string | null, input: ConnectionInput, env: Env, deps: Deps): Promise<ConnectionDoc> {
  const lock = lockOf(deps);
  const { kind, name } = input;
  const before = id ? await findConnection(id) : null;
  if (before && before.kind !== kind) throw new HttpError(400, "The kind of a connection cannot change. Add a new one.");
  if (!before && ONE_ONLY.includes(kind) && await Connection.exists({ kind })) throw new HttpError(409, `${CONNECTIONS[kind].name} is connected already. Edit that connection.`);

  const { details, keys } = split(input);
  if (before && Object.values(keys).some((k) => !k)) {
    // Otherwise anyone who may edit it could send the key to a site of their own.
    if (details.site !== before.details.site) throw new HttpError(400, "The site has changed, so enter the key again.");
    let old: Keys = {};
    try { old = keysOf(before, deps); } catch (e) { if (!keys[NEEDED[kind][0]]) throw new HttpError(409, `${reasonOf(e)}.`); }
    for (const key of Object.keys(keys)) keys[key] ||= old[key] ?? "";
  }
  const [needed, itsName] = NEEDED[kind];
  if (!keys[needed]) throw new HttpError(400, `Enter the ${itsName}.`);

  let learned: Details | null = null, error: string | null = null;
  try { learned = await check({ kind, details, keys }, env, deps); } catch (e) {
    error = reasonOf(e);
    if (input.kind !== "key" || !input.anyway) throw new HttpError(409, `${error}${/[.!?]$/.test(error) ? "" : "."}`);
  }
  if (kind === "whatsapp") details.appSecret = keys.appSecret ? "yes" : "";
  const oldBusiness = before?.details.businessId;
  // After a new name only, what someone switched off at Meta stays off.
  const fresh = !before || input.kind === "whatsapp" && (!!input.token || !!input.appSecret || details.phoneNumberId !== before.details.phoneNumberId || details.businessId !== oldBusiness);
  const c = before ?? new Connection({ kind });
  c.set({ name, details: { ...details, ...learned }, locked: lock.close(keys, boundTo(kind, details)), state: error ? "failed" : learned ? "working" : "untested", error, testedAt: error || learned ? deps.now() : null });
  c.markModified("details");
  await c.save();
  await putToWork(kind, env, deps, oldBusiness);
  return kind === "whatsapp" ? noteReceiving(c, keys, env, deps, fresh ? "ifFree" : "look") : c;
}

/** The numbers that a token may use, to choose from. With an `id`, empty keys are the saved ones. */
export async function findNumbers({ id, token, appSecret }: { id?: string | undefined; token: string; appSecret: string }, env: Env, deps: Deps): Promise<FoundNumber[]> {
  const old = id && (!token || !appSecret) ? keysOf(await findConnection(id), deps) : {};
  const keys = { token: token || old.token || "", appSecret: appSecret || old.appSecret || "" };
  if (!keys.token || !keys.appSecret) throw new HttpError(400, `Enter the ${keys.token ? "app secret" : "access token"}.`);
  const config = metaConfig(keys, env);
  const refused = (what: string) => (e: unknown): never => { throw new HttpError(409, `${what} WhatsApp said: ${reasonOf(e).replace(/\.$/, "")}.`); };
  const setup = metaSetup(config, keys.appSecret);
  await graph(config)("GET", "app").catch(refused("Check the access token."));
  const { lacks } = await setup.token().catch(refused(wrongSecret(keys.appSecret)));
  if (lacks.length) throw new HttpError(409, `The token may not do enough. Make a new one in Meta and tick ${lacks.join(" and ")}.`);
  return setup.numbers().catch(refused("The numbers of this account could not be read."));
}

/** The address of this app that Meta calls. */
export const metaAddress = (site: string) => `${site}/webhooks/meta`;

/**
 * Finds out whether messages from parties come in, and switches that on: "ifFree" only when no other app gets the messages of this
 * account, "always" also beside another app. Never takes over a Meta app that sends its messages elsewhere. That it cannot be switched on does not
 * stop the account from sending, so it is noted and not thrown.
 */
async function noteReceiving(c: ConnectionDoc, keys: Keys, env: Env, deps: Deps, how: "look" | "ifFree" | "always"): Promise<ConnectionDoc> {
  const address = deps.siteUrl ? metaAddress(deps.siteUrl) : "", { businessId } = c.details as { businessId: string };
  const silent = async (): Promise<string> => {
    if (!keys.appSecret) return "Add the app secret";
    if (!address) return "Set PUBLIC_URL on the server to the address of this app";
    if (!env.META_VERIFY_TOKEN) return "Set META_VERIFY_TOKEN on the server to any text";
    const setup = metaSetup(metaConfig({ ...c.details, ...keys }, env), keys.appSecret);
    const now = await setup.receiving(businessId, address);
    if (now.on) return "";
    // The site only: the rest of the address can hold a secret.
    if (now.goesTo && now.goesTo !== address) return `This Meta app sends its messages to ${URL.canParse(now.goesTo) ? new URL(now.goesTo).host : "another program"}. Use an app of its own here, so that the other program keeps working`;
    if (how !== "always" && now.others.length) return `${now.others.join(" and ")} already ${now.others.length === 1 ? "gets" : "get"} the messages of this account. Switch it on here only if both should get them; only one may answer`;
    if (how === "look") return "It is switched off at Meta";
    await setup.receive(businessId, address, env.META_VERIFY_TOKEN);
    return (await setup.receiving(businessId, address)).on ? "" : "Meta took the address, but does not send messages to it yet. Try again in a minute";
  };
  const why = await silent().catch((e: unknown) => `WhatsApp said: ${reasonOf(e)}`);
  c.set({ details: { ...c.details, receives: why ? "" : "yes", silent: why } });
  c.markModified("details");
  return c.save();
}

/** Someone wants the messages here, also when another app gets them too. */
export async function startReceiving(id: string, env: Env, deps: Deps): Promise<ConnectionDoc> {
  const c = await findConnection(id);
  if (c.kind !== "whatsapp") throw new HttpError(400, "Only WhatsApp receives messages.");
  let keys: Keys;
  try { keys = keysOf(c, deps); } catch (e) { throw new HttpError(409, `${reasonOf(e)}.`); }
  return noteReceiving(c, keys, env, deps, "always");
}

/** Asks again with what is saved. */
export async function testConnection(id: string, env: Env, deps: Deps): Promise<ConnectionDoc> {
  const c = await findConnection(id);
  let change: Partial<ConnectionFields>, keys: Keys = {};
  try {
    keys = keysOf(c, deps);
    const learned = await check({ kind: c.kind, details: c.details, keys }, env, deps);
    if (!learned) throw new HttpError(409, "There is no address to test with. Edit the connection and add one.");
    change = { state: "working", error: null, details: { ...c.details, ...learned } };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    change = { state: "failed", error: reasonOf(e) };
  }
  c.set({ ...change, testedAt: deps.now() });
  c.markModified("details");
  await c.save();
  return c.kind === "whatsapp" && c.state === "working" ? noteReceiving(c, keys, env, deps, "look") : c;
}

/** Keys can end by themselves, as Meta's test tokens do after a day. The Dashboard then says so. */
export async function testAccounts(env: Env, deps: Deps) {
  if (deps.lock) for (const { _id } of await Connection.find({ kind: { $in: ONE_ONLY } }).select("_id").lean()) await testConnection(String(_id), env, deps);
}

export async function removeConnection(id: string, env: Env, deps: Deps): Promise<ConnectionDoc> {
  const c = await findConnection(id);
  const live = (await usesOf())(c).filter((u) => u.active);
  if (live.length) throw new HttpError(409, `${live.map((u) => `"${u.name}"`).join(" and ")} still ${live.length === 1 ? "needs" : "need"} this connection. Switch ${live.length === 1 ? "it" : "them"} off or choose another connection there first.`);
  await c.deleteOne();
  await putToWork(c.kind, env, deps, c.details.businessId);
  return c;
}

/** After a change to an account. Files belong to one number, and templates to one WhatsApp account. */
async function putToWork(kind: ConnectionKind, env: Env, deps: Deps, oldBusiness: string | undefined) {
  if (kind === "key") return;
  const oldNumber = deps.phoneNumberId;
  await useConnections(env, deps);
  if (kind !== "whatsapp") return;
  if (deps.phoneNumberId !== oldNumber) {
    await Campaign.updateMany({ status: "Running" }, { status: "Paused", problem: "The WhatsApp number was changed. Go on only if this campaign should come from the new number" });
    await Campaign.updateMany({ waFileId: { $ne: null } }, { waFileId: null });
  }
  const now = await Connection.findOne({ kind: "whatsapp" }).lean();
  if (deps.account?.hasTemplates && now?.details.businessId !== oldBusiness) await syncTemplates(deps.account).catch((e: unknown) => console.error("templates of the new account", e));
}

export async function findConnection(id: string): Promise<ConnectionDoc> {
  const c = await Connection.findById(id);
  if (!c) throw new HttpError(404, "This connection no longer exists.");
  return c;
}

type Listed = FlattenMaps<ConnectionFields> & { _id: Types.ObjectId };

/** Which bots and workflows need a connection. Everything that writes to parties needs WhatsApp, so that is not listed. */
async function usesOf() {
  const [workflows, bots] = await Promise.all([Workflow.find().select("name active flow").sort({ name: 1 }).lean(), Bot.find().select("name active flow").sort({ name: 1 }).lean()]);
  const all = [...workflows.map((w) => ({ ...w, kind: "workflow" as FlowKind })), ...bots.map((b) => ({ ...b, kind: "bot" as FlowKind }))];
  const needs = (flow: Flow, c: Pick<Listed, "_id" | "kind">) => flow.boxes.some((b) => (c.kind === "google" ? b.type === "sheet" || b.type === "read" : c.kind === "key" && b.type === "call" && b.data.connectionId === String(c._id)));
  return (c: Pick<Listed, "_id" | "kind">) => all.filter((f) => needs(f.flow, c)).map((f) => ({ id: String(f._id), name: f.name, kind: f.kind, active: f.active }));
}

export async function connectionList(env: Env, deps: Deps): Promise<ConnectionList> {
  const [saved, uses] = await Promise.all([Connection.find().sort({ createdAt: 1 }).lean(), usesOf()]);
  const has = (kind: ConnectionKind) => saved.some((c) => c.kind === kind);
  return {
    items: saved.map((c): ConnectionRow => ({ id: String(c._id), kind: c.kind, name: c.name, details: c.details, state: c.state, error: c.error, testedAt: c.testedAt?.toISOString() ?? null, usedBy: uses(c) })),
    ready: !!deps.lock,
    fromServer: [...(!has("whatsapp") && deps.sender.ready ? ["whatsapp" as const] : []), ...(!has("google") && deps.sheets ? ["google" as const] : [])],
  };
}

/** For the box that calls another program. */
export const connectionNames = async (): Promise<ConnectionName[]> => (await Connection.find({ kind: "key" }).sort({ name: 1 }).lean()).map((c) => ({ id: String(c._id), name: c.name, site: c.details.site! }));

type Answered = Awaited<ReturnType<typeof tryCall>>;

/** Makes the call of a box, with the key of the connection that is chosen there. */
export async function callAs(connectionId: string | undefined, call: CallRequest, deps: Deps): Promise<Answered> {
  if (!connectionId) return tryCall(call, deps.callOut ?? callOut);
  const refused = (error: string): Answered => ({ text: "", error, later: false, status: null });
  const c = await Connection.findOne({ _id: connectionId, kind: "key" }).lean();
  if (!c) return refused("The connection of this box was deleted. Choose another");
  let keys: Keys;
  try { keys = keysOf(c, deps); } catch (e) { return refused(reasonOf(e)); }
  const answer = await callWith({ ...c, keys }, call, deps);
  const change = answer.status === 401 || answer.status === 403 ? { state: "failed" as const, error: answer.error } : answer.error ? null : { state: "working" as const, error: null };
  if (change && change.state !== c.state) await Connection.updateOne({ _id: c._id }, { ...change, testedAt: deps.now() });
  return answer;
}

async function callWith({ details, keys }: { kind: "key"; details: Details; keys: Keys } | (Listed & { keys: Keys }), call: CallRequest, deps: Deps): Promise<Answered> {
  const { site, place, field } = details as { site: string; place: KeyPlace; field: string };
  const key = keys.key!;
  const url = URL.canParse(call.url) ? new URL(call.url) : null;
  if (url?.origin !== site) return { text: "", error: `The key is only for ${site}, so it was not sent to another address`, later: false, status: null };
  const headers = { ...call.headers };
  const setHeader = (name: string, value: string) => {
    for (const given of Object.keys(headers)) if (given.toLowerCase() === name.toLowerCase()) delete headers[given];
    headers[name] = value;
  };
  if (place === "bearer") setHeader("Authorization", `Bearer ${key}`);
  if (place === "header") setHeader(field, key);
  if (place === "basic") setHeader("Authorization", `Basic ${Buffer.from(`${field}:${key}`).toString("base64")}`);
  if (place === "query") url.search = `${url.search ? `${url.search}&` : "?"}${encodeURIComponent(field)}=${encodeURIComponent(key)}`;
  // Some programs send back what they got. Run history must not show the key.
  const inJson = JSON.stringify(key).slice(1, -1);
  const forms = [key, encodeURIComponent(key), inJson, inJson.replaceAll("/", "\\/"), Buffer.from(`${field}:${key}`).toString("base64")].filter((form) => form.length > 5);
  const answer = await tryCall({ ...call, url: url.href, headers }, async (request) => {
    const { status, text } = await (deps.callOut ?? callOut)(request);
    return { status, text: forms.reduce((all, form) => all.replaceAll(form, "***"), text) };
  });
  return answer.status === 401 || answer.status === 403 ? { ...answer, error: `It refused the key (error ${answer.status})` } : answer;
}
