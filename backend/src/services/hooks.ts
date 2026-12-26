/** Tells other apps, and our own workflows, about changes here. Calls wait in the database, so a slow or broken app never holds anything up. */
import { createHmac, randomBytes } from "node:crypto";
import type { HookEvent } from "../../../shared/api.ts";
import { Hook, HookCall, type ComplaintDoc, type ContactDoc } from "../models.ts";
import { fieldsOf } from "./contacts.ts";
import { startOn } from "./runs.ts";

const MAX_TRIES = 6;

export const newSecret = () => randomBytes(24).toString("hex");

/** Only public https addresses: nothing inside our own network. */
export function hookUrlProblem(url: string): string | null {
  const parsed = URL.canParse(url) ? new URL(url) : null;
  if (parsed?.protocol !== "https:") return "The address must start with https://";
  const host = parsed.hostname;
  const inside = !host.includes(".") || /^[\d.]+$/.test(host) || host.startsWith("[") || /\.(local|localhost|internal|lan|home)$/.test(host);
  return inside ? "Use a public web address." : null;
}

/** `quiet`: a workflow made the change, so it sets off no other workflow. Otherwise two of them could go round for ever. */
export async function tell(event: HookEvent, data: object, { quiet = false } = {}) {
  if (!quiet) await startOn(event, data);
  const hooks = await Hook.find({ active: true, events: event }).lean();
  if (!hooks.length) return;
  const body = JSON.stringify({ event, at: new Date().toISOString(), data });
  await HookCall.insertMany(hooks.map((h) => ({ hookId: h._id, body })));
}

export const contactData = (c: ContactDoc) => ({ id: String(c._id), ...fieldsOf(c), tags: [...c.tags], noOffers: c.optedOut });
export const complaintData = (c: ComplaintDoc, contact: ContactDoc | null) => ({
  id: String(c._id), no: c.no, status: c.status, area: c.area, machineNo: c.machineNo, category: c.category, issue: c.issue, contact: contact && contactData(contact),
});

export async function runHookCalls(now = new Date(), fetchFn: typeof fetch = fetch) {
  for (;;) {
    // Pushing the next try ahead claims the call, as for the Google Sheet rows.
    const call = await HookCall.findOneAndUpdate(
      { status: "waiting", nextTryAt: { $lte: now } },
      [{ $set: { tries: { $add: ["$tries", 1] }, nextTryAt: { $add: [now, { $multiply: [60_000, { $pow: [3, { $add: ["$tries", 1] }] }] }] } } }],
      { sort: { at: 1 }, returnDocument: "after", updatePipeline: true },
    );
    if (!call) return;
    const hook = await Hook.findById(call.hookId).lean();
    if (!hook?.active) { await call.deleteOne(); continue; }
    let error: string | null = null;
    try {
      const signature = createHmac("sha256", hook.secret).update(call.body).digest("hex");
      const res = await fetchFn(hook.url, { method: "POST", headers: { "content-type": "application/json", "x-signature-256": `sha256=${signature}` }, body: call.body, redirect: "error", signal: AbortSignal.timeout(10_000) });
      if (!res.ok) error = `It answered ${res.status}`;
    } catch { error = "It could not be reached"; }
    await HookCall.updateOne({ _id: call._id }, { status: !error ? "done" : call.tries >= MAX_TRIES ? "failed" : "waiting", error });
  }
}
