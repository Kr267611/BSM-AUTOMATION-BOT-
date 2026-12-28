/** Calls to other programs whose answer comes back into a workflow. People write the addresses, so none of them may lead into our own network. */
import { lookup } from "node:dns";
import https from "node:https";
import { BlockList, type LookupFunction } from "node:net";
import { hookUrlProblem } from "./hooks.ts";

export type CallRequest = { method: string; url: string; headers: Record<string, string>; body: string | null };
export type Answer = { status: number; text: string };

const WAIT_MS = 15_000;
const MAX_BYTES = 1_000_000;
const MAX_HOPS = 5;

const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) inside.addSubnet(net, bits, "ipv4");
for (const [net, bits] of [["::", 127], ["64:ff9b::", 96], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const) inside.addSubnet(net, bits, "ipv6");
export const isInside = (address: string) => inside.check(address, address.includes(":") ? "ipv6" : "ipv4");

/** The connection goes to the address that was checked here, so a name cannot point somewhere else a moment later. */
const publicOnly: LookupFunction = (host, options, done) => lookup(host, { ...options, all: true }, (error, found) => {
  const open = found?.filter((a) => !isInside(a.address)) ?? [];
  if (error || !open.length) done(error ?? new Error("Use a public web address."), "", 0);
  else if (options.all) done(null, open);
  else done(null, open[0]!.address, open[0]!.family);
});

/** Follows the address when it moves, as Google's scripts always do. `net` is for the tests. */
export async function callOut(call: CallRequest, net = { request: https.request, lookup: publicOnly }): Promise<Answer> {
  let { method, url, headers, body } = call;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const problem = hookUrlProblem(url);
    if (problem) throw new Error(problem);
    const { status, text, moved } = await once({ method, url, headers, body }, net);
    if (!moved) return { status, text };
    const next = new URL(moved, url);
    // The keys were meant for the first site only.
    if (next.host !== new URL(url).host) headers = {};
    if (status < 307) { method = "GET"; body = null; }
    url = next.href;
  }
  throw new Error("It kept sending us to another address");
}

function once({ method, url, headers, body }: CallRequest, net: { request: typeof https.request; lookup: LookupFunction }) {
  const { hostname, port, pathname, search } = new URL(url);
  return new Promise<Answer & { moved: string | null }>((resolve, reject) => {
    const fail = (e: NodeJS.ErrnoException) => reject(e.name === "AbortError" || e.name === "TimeoutError" ? new Error("It did not answer in time") : e.code ? new Error("It could not be reached") : e);
    const req = net.request({
      hostname, port, path: pathname + search, method, lookup: net.lookup, signal: AbortSignal.timeout(WAIT_MS),
      headers: { accept: "application/json, */*", ...(body === null ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(body) }), ...headers },
    }, (res) => {
      const parts: Buffer[] = [];
      let size = 0;
      res.on("data", (part: Buffer) => { size += part.length; if (size > MAX_BYTES) req.destroy(new Error("Its answer is too long")); else parts.push(part); });
      res.on("error", fail);
      res.on("end", () => resolve({ status: res.statusCode!, text: Buffer.concat(parts).toString("utf8"), moved: [301, 302, 303, 307, 308].includes(res.statusCode!) ? res.headers.location ?? null : null }));
    });
    req.on("error", fail);
    req.end(body ?? undefined);
  });
}

/** `later`: the same call may work in a little while. */
export async function tryCall(call: CallRequest, send: (call: CallRequest) => Promise<Answer>): Promise<{ text: string; error: string | null; later: boolean; status: number | null }> {
  try {
    const { status, text } = await send(call);
    const good = status >= 200 && status < 300;
    return { text, error: good ? null : `It answered with error ${status}${text.trim() ? `: ${text.trim().slice(0, 200)}` : ""}`, later: status === 429 || status >= 500, status };
  } catch (e) { return { text: "", error: e instanceof Error ? e.message : String(e), later: true, status: null }; }
}

/** The address as it may be shown: what comes after the ? can hold a key. */
export const shownUrl = (url: string) => (URL.canParse(url) ? new URL(url).host + new URL(url).pathname : url);
