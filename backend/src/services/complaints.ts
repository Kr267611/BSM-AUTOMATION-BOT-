import { numbered } from "../engine/run.ts";
import { Complaint, Counter, type ContactDoc } from "../models.ts";
import { isDuplicate } from "./contacts.ts";
import { complaintData, tell } from "./hooks.ts";

export async function nextNumber(name: string): Promise<number> {
  const next = () => Counter.findOneAndUpdate({ _id: name }, { $inc: { value: 1 } }, { upsert: true, returnDocument: "after" });
  const counter = await next().catch((e) => { if (isDuplicate(e)) return next(); throw e; });
  return counter!.value;
}

type NewComplaint = { area: string; machineNo: string; category: string; issue: string; photoId?: string | null; prefix?: string; digits?: number };

export async function addComplaint(contact: ContactDoc, { prefix = "C-", digits = 4, ...fields }: NewComplaint) {
  const complaint = await Complaint.create({ ...fields, contactId: contact._id, no: numbered(prefix, digits, await nextNumber("complaints")) });
  await tell("complaint.added", complaintData(complaint, contact));
  return complaint;
}
