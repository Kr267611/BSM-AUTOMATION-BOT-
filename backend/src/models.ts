import mongoose, { Schema, type HydratedDocument, type InferSchemaType, type Types } from "mongoose";
import type { Access } from "../../shared/access.ts";
import { COMPLAINT_STATUSES, type Audience, type CampaignStatus, type HookEvent, type Rates, type ReceiverStatus, type Role, type RunStatus, type RunStep, type Sample } from "../../shared/api.ts";
import type { ConnectionKind, ConnectionState } from "../../shared/connection.ts";
import type { FieldKind, Filter } from "../../shared/contacts.ts";
import { ENGAGEMENT, type Flow, type TriggerOn } from "../../shared/flow.ts";
import { GROUPS, type Groups } from "../../shared/marketing.ts";
import type { N8nDrawing } from "../../shared/n8n.ts";
import type { Category, SlotValue, TemplateContent, TemplateStatus } from "../../shared/template.ts";
import type { State } from "./engine/run.ts";

export const ROLES = ["Admin", "MIS", "Sales", "CRM"] as const satisfies Role[];
export type { Role };

const id = Schema.Types.ObjectId;
/** Unique among the documents that have the field as text; several may lack it. */
const uniqueIfSet = (field: string) => ({ unique: true, partialFilterExpression: { [field]: { $type: "string" } } });

const userSchema = new Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, trim: true, lowercase: true, unique: true },
  /** WhatsApp number for alerts, digits with country code. */
  phone: { type: String, default: null },
  role: { type: String, enum: ROLES, required: true },
  passwordHash: { type: String, required: true, select: false },
  active: { type: Boolean, default: true },
  /** Goes up when the password changes, which ends older logins. */
  loginVersion: { type: Number, default: 1 },
}, { timestamps: true });
export type UserDoc = HydratedDocument<InferSchemaType<typeof userSchema>>;
export const User = mongoose.model("User", userSchema);

/** A party in the marketing series. */
const marketingSchema = new Schema({
  /** They agreed to get messages. */
  ok: { type: Boolean, default: false },
  group: { type: String, enum: GROUPS, default: "none" }, greeting: { type: String, default: "" },
  /** The templates that they got, and how many. */
  got: { type: [id], default: [] }, sent: { type: Number, default: 0 },
  /** The last try, and the last message that WhatsApp took. */
  triedAt: { type: Date, default: null }, lastAt: { type: Date, default: null },
  answer: { type: String, default: "" }, answeredAt: { type: Date, default: null },
  /** `fails`: one after the other. */
  problem: { type: String, default: null }, fails: { type: Number, default: 0 },
}, { _id: false });

/** Known by phone or by WhatsApp user ID: WhatsApp leaves the phone out for people who use a username. */
const contactSchema = new Schema({
  phone: { type: String, default: null },
  waUserId: { type: String, default: null },
  name: { type: String, default: "" },
  city: { type: String, default: "" },
  salesAgent: { type: String, default: "" },
  engagement: { type: String, enum: [...ENGAGEMENT, null], default: null },
  optedOut: { type: Boolean, default: false },
  optedOutAt: { type: Date, default: null },
  custom: { type: Map, of: String, default: {} },
  tags: { type: [String], default: [] },
  assignedTo: { type: id, ref: "User", default: null },
  /** Until then a person has the chat, and only exact words get a bot reply. */
  handoverUntil: { type: Date, default: null },
  /** Messages that nobody in the team has opened yet. */
  unread: { type: Number, default: 0 },
  lastInboundAt: { type: Date, default: null },
  lastMessageAt: { type: Date, default: null },
  lastMessage: { type: String, default: "" },
  /** Null for whoever is not in the marketing list. */
  marketing: { type: marketingSchema, default: null },
}, { timestamps: true });
contactSchema.index({ "marketing.ok": 1 }, { partialFilterExpression: { "marketing.ok": { $exists: true } } });
contactSchema.index({ phone: 1 }, uniqueIfSet("phone"));
contactSchema.index({ waUserId: 1 }, uniqueIfSet("waUserId"));
contactSchema.index({ lastMessageAt: -1 });
contactSchema.index({ createdAt: -1, _id: -1 });
contactSchema.index({ tags: 1 });
export type ContactFields = InferSchemaType<typeof contactSchema>;
export type ContactDoc = HydratedDocument<ContactFields>;
export const Contact = mongoose.model("Contact", contactSchema);

const attachedFile = new Schema({ waId: { type: String, default: null }, fileId: { type: id, ref: "File", default: null }, mime: { type: String, default: "" }, name: { type: String, default: "" } }, { _id: false });
const messageSchema = new Schema({
  contactId: { type: id, ref: "Contact", required: true },
  direction: { type: String, enum: ["in", "out"], required: true },
  kind: { type: String, enum: ["text", "button", "media", "template"], required: true },
  text: { type: String, default: "" },
  options: { type: [String], default: undefined },
  /** `waId`: the file at WhatsApp, which keeps it for a few days. `fileId`: our own copy. */
  file: { type: attachedFile, default: null },
  waMessageId: { type: String, default: null },
  botId: { type: id, ref: "Bot", default: null },
  userId: { type: id, ref: "User", default: null },
  campaignId: { type: id, ref: "Campaign", default: null },
  workflowId: { type: id, ref: "Workflow", default: null },
  /** Set when it is part of the marketing series, or when n8n sent it. `ref`: a name for the message, so that it goes out only once. */
  marketing: { type: Boolean, default: undefined },
  n8n: { type: Boolean, default: undefined },
  ref: { type: String, default: undefined },
  /** What WhatsApp billed it as, and the price in rupees. Empty until WhatsApp says so. */
  billedAs: { type: String, default: null },
  cost: { type: Number, default: null },
  status: { type: String, enum: ["received", "sending", "sent", "delivered", "read", "failed"], required: true },
  error: { type: String, default: null },
  /** Incoming only: false until the bots have dealt with it. */
  handled: { type: Boolean, default: true },
  at: { type: Date, required: true },
});
messageSchema.index({ waMessageId: 1 }, uniqueIfSet("waMessageId"));
messageSchema.index({ ref: 1 }, uniqueIfSet("ref"));
messageSchema.index({ contactId: 1, at: -1 });
messageSchema.index({ marketing: 1, status: 1 }, { partialFilterExpression: { marketing: true } });
messageSchema.index({ n8n: 1, at: -1 }, { partialFilterExpression: { n8n: true } });
messageSchema.index({ at: -1 });
messageSchema.index({ campaignId: 1, contactId: 1 }, { partialFilterExpression: { campaignId: { $type: "objectId" } } });
messageSchema.index({ workflowId: 1, at: -1 }, { partialFilterExpression: { workflowId: { $type: "objectId" } } });
export type MessageDoc = HydratedDocument<InferSchemaType<typeof messageSchema>>;
export const Message = mongoose.model("Message", messageSchema);

export interface BotFields {
  name: string; active: boolean; flow: Flow;
  /** Goes up with each save, so that two people cannot overwrite each other. */
  version: number;
  updatedBy: Types.ObjectId | null; createdAt: Date; updatedAt: Date;
}
const botSchema = new Schema<BotFields>({
  name: { type: String, required: true, trim: true },
  active: { type: Boolean, default: false },
  flow: { type: Schema.Types.Mixed, required: true },
  version: { type: Number, default: 1 },
  updatedBy: { type: id, ref: "User", default: null },
}, { timestamps: true, minimize: false });
export type BotDoc = HydratedDocument<BotFields>;
export const Bot = mongoose.model<BotFields>("Bot", botSchema);

export interface WorkflowFields extends BotFields {
  /** What sets it off, as in its start box. */
  on: TriggerOn;
  /** The secret end of the address that other programs call. */
  key: string;
  sample: Sample;
  /** When it starts next. Only for one that is on and starts by the clock. */
  nextAt: Date | null;
}
const workflowSchema = new Schema<WorkflowFields>({
  name: { type: String, required: true, trim: true },
  active: { type: Boolean, default: false },
  flow: { type: Schema.Types.Mixed, required: true },
  on: { type: String, required: true },
  key: { type: String, required: true, unique: true },
  sample: { type: Schema.Types.Mixed, default: null },
  nextAt: { type: Date, default: null },
  version: { type: Number, default: 1 },
  updatedBy: { type: id, ref: "User", default: null },
}, { timestamps: true, minimize: false });
workflowSchema.index({ on: 1, active: 1 });
export type WorkflowDoc = HydratedDocument<WorkflowFields>;
export const Workflow = mongoose.model<WorkflowFields>("Workflow", workflowSchema);

/** One run of a workflow. It waits here first, so that a restart loses nothing. */
export interface WorkflowRunFields {
  workflowId: Types.ObjectId; contactId: Types.ObjectId | null; status: RunStatus; data: Record<string, string>;
  /** For the run of one row of a sheet: the run that read the sheet, and the number of the row's party. */
  from: Types.ObjectId | null; phone: string | null;
  /** The box it is at, and the values it has there: a new try goes on from that box, and so does a run after a "Wait" box. */
  boxId: string | null; vars: Record<string, string>; steps: RunStep[];
  tries: number; nextTryAt: Date; triedAt: Date | null; error: string | null; at: Date; endedAt: Date | null;
}
const workflowRunSchema = new Schema<WorkflowRunFields>({
  workflowId: { type: id, ref: "Workflow", required: true }, contactId: { type: id, ref: "Contact", default: null },
  status: { type: String, enum: ["waiting", "running", "done", "failed"] satisfies RunStatus[], default: "waiting" },
  from: { type: id, default: null }, phone: { type: String, default: null },
  data: { type: Schema.Types.Mixed, default: {} }, boxId: { type: String, default: null }, vars: { type: Schema.Types.Mixed, default: {} }, steps: { type: Schema.Types.Mixed, default: [] },
  tries: { type: Number, default: 0 }, nextTryAt: { type: Date, default: Date.now }, triedAt: { type: Date, default: null }, error: { type: String, default: null }, at: { type: Date, default: Date.now }, endedAt: { type: Date, default: null },
}, { minimize: false });
workflowRunSchema.index({ status: 1, nextTryAt: 1 });
workflowRunSchema.index({ workflowId: 1, at: -1 });
workflowRunSchema.index({ at: -1 });
workflowRunSchema.index({ from: 1 }, { partialFilterExpression: { from: { $type: "objectId" } } });
// Counts from the end, so that a run in a long "Wait" box is not lost.
workflowRunSchema.index({ endedAt: 1 }, { expireAfterSeconds: 90 * 24 * 3600 });
export type WorkflowRunDoc = HydratedDocument<WorkflowRunFields>;
export const WorkflowRun = mongoose.model<WorkflowRunFields>("WorkflowRun", workflowRunSchema);

/** A party in the middle of a bot's question. */
export interface SessionFields { contactId: Types.ObjectId; botId: Types.ObjectId; state: State; until: Date; }
const sessionSchema = new Schema<SessionFields>({
  contactId: { type: id, ref: "Contact", required: true, unique: true },
  botId: { type: id, ref: "Bot", required: true },
  state: { type: Schema.Types.Mixed, required: true },
  /** When the wait ends: the question's own time, or the 24-hour window. */
  until: { type: Date, required: true, index: true },
}, { minimize: false });
export const Session = mongoose.model<SessionFields>("Session", sessionSchema);

const webhookLogSchema = new Schema({
  source: { type: String, enum: ["meta", "combot"], required: true },
  raw: { type: Schema.Types.Mixed },
  status: { type: String, enum: ["new", "done", "notUnderstood", "failed"], default: "new" },
  tries: { type: Number, default: 0 },
  error: { type: String, default: null },
  at: { type: Date, default: Date.now },
}, { minimize: false });
webhookLogSchema.index({ status: 1, at: 1 });
webhookLogSchema.index({ at: 1 }, { expireAfterSeconds: 30 * 24 * 3600 });
export const WebhookLog = mongoose.model("WebhookLog", webhookLogSchema);

const counterSchema = new Schema({ _id: { type: String, required: true }, value: { type: Number, default: 0 } });
export const Counter = mongoose.model("Counter", counterSchema);

/** Rows waiting to be written to a Google Sheet. */
const sheetRowSchema = new Schema({
  spreadsheetId: { type: String, required: true },
  tab: { type: String, required: true },
  cells: [{ _id: false, header: { type: String, required: true }, value: { type: String, default: "" } }],
  status: { type: String, enum: ["waiting", "done", "failed"], default: "waiting" },
  tries: { type: Number, default: 0 },
  nextTryAt: { type: Date, default: Date.now },
  error: { type: String, default: null },
  at: { type: Date, default: Date.now },
});
sheetRowSchema.index({ status: 1, nextTryAt: 1 });
export const SheetRow = mongoose.model("SheetRow", sheetRowSchema);

const alertSchema = new Schema({
  userId: { type: id, ref: "User", required: true },
  /** Empty when a workflow without a party tells the team something. */
  contactId: { type: id, ref: "Contact", default: null },
  text: { type: String, required: true },
  seenAt: { type: Date, default: null },
  at: { type: Date, default: Date.now },
});
alertSchema.index({ userId: 1, seenAt: 1, at: -1 });
export const Alert = mongoose.model("Alert", alertSchema);

const fieldSchema = new Schema({
  key: { type: String, required: true, unique: true },
  label: { type: String, required: true, trim: true },
  kind: { type: String, enum: ["text", "number", "date", "choice"] satisfies FieldKind[], required: true },
  choices: { type: [String], default: [] },
}, { timestamps: true });
export const Field = mongoose.model("Field", fieldSchema);

export interface SegmentFields { name: string; filter: Filter; createdAt: Date }
const segmentSchema = new Schema<SegmentFields>({ name: { type: String, required: true, trim: true }, filter: { type: Schema.Types.Mixed, required: true } }, { timestamps: true, minimize: false });
export const Segment = mongoose.model<SegmentFields>("Segment", segmentSchema);

/** Files that the team uploaded, and photos that must outlive WhatsApp's own copy. */
const fileSchema = new Schema({
  name: { type: String, default: "" }, mime: { type: String, required: true }, data: { type: Buffer, required: true, select: false },
  /** Uploaded by the team, so anyone in the team may see it. */
  shared: { type: Boolean, default: false },
}, { timestamps: true });
export type FileDoc = HydratedDocument<InferSchemaType<typeof fileSchema>>;
export const File = mongoose.model("File", fileSchema);

export interface TemplateFields {
  name: string; language: string; category: Category; status: TemplateStatus; content: TemplateContent;
  /** Blanks have names instead of numbers. Only for templates made at Meta. */
  named: boolean; metaId: string | null; fileId: Types.ObjectId | null; reason: string | null; unsupported: string | null; createdAt: Date; updatedAt: Date;
}
const templateSchema = new Schema<TemplateFields>({
  name: { type: String, required: true }, language: { type: String, required: true }, category: { type: String, required: true },
  status: { type: String, enum: ["Draft", "Pending", "Approved", "Rejected", "Paused", "Disabled"], default: "Draft" },
  content: { type: Schema.Types.Mixed, required: true }, named: { type: Boolean, default: false }, metaId: { type: String, default: null },
  fileId: { type: id, ref: "File", default: null }, reason: { type: String, default: null }, unsupported: { type: String, default: null },
}, { timestamps: true, minimize: false });
templateSchema.index({ name: 1, language: 1 }, { unique: true });
export type TemplateDoc = HydratedDocument<TemplateFields>;
export const Template = mongoose.model<TemplateFields>("Template", templateSchema);

export interface CampaignFields {
  name: string; status: CampaignStatus; templateId: Types.ObjectId; templateName: string; audience: Audience; audienceName: string; values: Record<string, SlotValue>;
  fileId: Types.ObjectId | null; waFileId: string | null; scheduledAt: Date | null; startedAt: Date | null; finishedAt: Date | null;
  /** When the list of receivers was complete. */
  listedAt: Date | null; problem: string | null; createdBy: Types.ObjectId; createdAt: Date; updatedAt: Date;
}
const campaignSchema = new Schema<CampaignFields>({
  name: { type: String, required: true, trim: true }, status: { type: String, enum: ["Draft", "Scheduled", "Running", "Paused", "Done", "Stopped"], default: "Draft", index: true },
  templateId: { type: id, ref: "Template", required: true }, templateName: { type: String, required: true },
  audience: { type: Schema.Types.Mixed, required: true }, audienceName: { type: String, default: "" }, values: { type: Schema.Types.Mixed, default: {} },
  fileId: { type: id, ref: "File", default: null }, waFileId: { type: String, default: null },
  scheduledAt: { type: Date, default: null }, startedAt: { type: Date, default: null }, listedAt: { type: Date, default: null }, finishedAt: { type: Date, default: null },
  problem: { type: String, default: null }, createdBy: { type: id, ref: "User", required: true },
}, { timestamps: true, minimize: false });
export type CampaignDoc = HydratedDocument<CampaignFields>;
export const Campaign = mongoose.model<CampaignFields>("Campaign", campaignSchema);

const RECEIVER_STATUSES: ReceiverStatus[] = ["waiting", "sending", "sent", "delivered", "read", "failed", "skipped"];
/** One party in one campaign. */
const receiverSchema = new Schema({
  campaignId: { type: id, ref: "Campaign", required: true },
  contactId: { type: id, ref: "Contact", required: true },
  status: { type: String, enum: RECEIVER_STATUSES, default: "waiting" },
  tries: { type: Number, default: 0 },
  nextTryAt: { type: Date, default: Date.now },
  triedAt: { type: Date, default: null },
  error: { type: String, default: null },
  repliedAt: { type: Date, default: null },
  /** The first thing they wrote back, and the first button they tapped. */
  reply: { type: String, default: "" },
  tapped: { type: String, default: "" },
});
receiverSchema.index({ campaignId: 1, contactId: 1 }, { unique: true });
receiverSchema.index({ campaignId: 1, status: 1, nextTryAt: 1 });
receiverSchema.index({ status: 1, triedAt: 1 });
export type ReceiverDoc = HydratedDocument<InferSchemaType<typeof receiverSchema>>;
export const Receiver = mongoose.model("Receiver", receiverSchema);

const complaintSchema = new Schema({
  no: { type: String, required: true, index: true },
  contactId: { type: id, ref: "Contact", required: true, index: true },
  area: { type: String, default: "" }, machineNo: { type: String, default: "" }, category: { type: String, default: "" }, issue: { type: String, default: "" },
  /** The message that holds the photo. */
  photoId: { type: id, ref: "Message", default: null },
  status: { type: String, enum: COMPLAINT_STATUSES, default: "Open" },
  assignedTo: { type: id, ref: "User", default: null },
  notes: [{ _id: false, by: String, text: String, at: Date }],
  closedAt: { type: Date, default: null },
}, { timestamps: true });
complaintSchema.index({ status: 1, createdAt: -1 });
export type ComplaintDoc = HydratedDocument<InferSchemaType<typeof complaintSchema>>;
export const Complaint = mongoose.model("Complaint", complaintSchema);

const savedReplySchema = new Schema({ name: { type: String, required: true, trim: true }, text: { type: String, required: true } }, { timestamps: true });
export const SavedReply = mongoose.model("SavedReply", savedReplySchema);

export interface RoleAccessFields { _id: string; access: Access }
const roleAccessSchema = new Schema<RoleAccessFields>({ _id: { type: String, required: true }, access: { type: Schema.Types.Mixed, required: true } });
export const RoleAccess = mongoose.model<RoleAccessFields>("RoleAccess", roleAccessSchema);

export interface SettingFields { _id: string; value: Rates }
const settingSchema = new Schema<SettingFields>({ _id: { type: String, required: true }, value: { type: Schema.Types.Mixed, required: true } });
export const Setting = mongoose.model<SettingFields>("Setting", settingSchema);

const activitySchema = new Schema({ userId: { type: id, ref: "User", default: null }, who: { type: String, required: true }, text: { type: String, required: true }, path: { type: String, default: null }, at: { type: Date, default: Date.now } });
activitySchema.index({ at: -1 }, { expireAfterSeconds: 2 * 365 * 24 * 3600 });
export const Activity = mongoose.model("Activity", activitySchema);

/** An account in another program. `locked`: its keys, which only the server's CONNECTIONS_KEY opens. */
export interface ConnectionFields { kind: ConnectionKind; name: string; details: Record<string, string>; locked: string; state: ConnectionState; error: string | null; testedAt: Date | null }
const connectionSchema = new Schema<ConnectionFields>({
  kind: { type: String, required: true }, name: { type: String, required: true, trim: true }, details: { type: Schema.Types.Mixed, default: {} }, locked: { type: String, required: true },
  state: { type: String, enum: ["working", "failed", "untested"], default: "untested" }, error: { type: String, default: null }, testedAt: { type: Date, default: null },
}, { timestamps: true, minimize: false });
export const Connection = mongoose.model<ConnectionFields>("Connection", connectionSchema);
export type ConnectionDoc = HydratedDocument<ConnectionFields>;

/**
 * Another app that wants to hear about changes here. `n8n`: the one that also sends through this app, with `secret` as its key. Its `url`
 * is empty until n8n wants the answers, and `problem` says why it did not take the last one. `heardAt`: its last call, and `refused` why
 * that call came to nothing.
 */
export interface HookFields { name: string; url: string; secret: string; events: HookEvent[]; active: boolean; n8n?: boolean; problem?: string | null; heardAt?: Date | null; refused?: string | null }
const hookSchema = new Schema<HookFields>({
  name: { type: String, required: true, trim: true }, url: { type: String, default: "" }, secret: { type: String, required: true }, events: { type: [String], default: [] }, active: { type: Boolean, default: true },
  n8n: { type: Boolean, default: undefined }, problem: { type: String, default: undefined }, heardAt: { type: Date, default: undefined }, refused: { type: String, default: undefined },
}, { timestamps: true });
hookSchema.index({ n8n: 1 }, { unique: true, partialFilterExpression: { n8n: true } });
export const Hook = mongoose.model<HookFields>("Hook", hookSchema);

const hookCallSchema = new Schema({
  hookId: { type: id, ref: "Hook", required: true }, body: { type: String, required: true },
  status: { type: String, enum: ["waiting", "done", "failed"], default: "waiting" }, tries: { type: Number, default: 0 }, nextTryAt: { type: Date, default: Date.now }, error: { type: String, default: null }, at: { type: Date, default: Date.now },
});
hookCallSchema.index({ status: 1, nextTryAt: 1 });
hookCallSchema.index({ hookId: 1, at: -1 });
hookCallSchema.index({ at: 1 }, { expireAfterSeconds: 14 * 24 * 3600 });
export const HookCall = mongoose.model("HookCall", hookCallSchema);

/** A workflow of n8n from a file, for whoever has no key for n8n's API. The ID is n8n's. */
export interface N8nFileFields { _id: string; drawing: N8nDrawing; at: Date }
const n8nFileSchema = new Schema<N8nFileFields>({ _id: { type: String, required: true }, drawing: { type: Schema.Types.Mixed, required: true }, at: { type: Date, required: true } });
export const N8nFile = mongoose.model<N8nFileFields>("N8nFile", n8nFileSchema);

/** The marketing series. There is one. `runAt`: when the round that is going out now began. */
export interface SeriesFields {
  _id: string; active: boolean; days: number[]; at: string; perDay: number; groups: Groups;
  nextAt: Date | null; runAt: Date | null; last: { at: Date; sent: number; failed: number } | null; problem: string | null;
}
const seriesSchema = new Schema<SeriesFields>({
  _id: { type: String, required: true }, active: { type: Boolean, default: false }, days: { type: [Number], default: [2, 4] }, at: { type: String, default: "11:30" }, perDay: { type: Number, default: 50 },
  groups: { type: Schema.Types.Mixed, required: true }, nextAt: { type: Date, default: null }, runAt: { type: Date, default: null }, last: { type: Schema.Types.Mixed, default: null }, problem: { type: String, default: null },
}, { minimize: false });
export const Series = mongoose.model<SeriesFields>("Series", seriesSchema);
