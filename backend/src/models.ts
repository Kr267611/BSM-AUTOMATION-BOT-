import mongoose, { Schema, type HydratedDocument, type InferSchemaType, type Types } from "mongoose";
import { ENGAGEMENT, type Flow } from "../../shared/flow.ts";
import type { State } from "./engine/run.ts";

export const ROLES = ["Admin", "MIS", "Sales", "CRM"] as const;
export type Role = (typeof ROLES)[number];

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
  assignedTo: { type: id, ref: "User", default: null },
  /** Until then a person has the chat, and only exact words get a bot reply. */
  handoverUntil: { type: Date, default: null },
  lastInboundAt: { type: Date, default: null },
  lastMessageAt: { type: Date, default: null },
  lastMessage: { type: String, default: "" },
}, { timestamps: true });
contactSchema.index({ phone: 1 }, uniqueIfSet("phone"));
contactSchema.index({ waUserId: 1 }, uniqueIfSet("waUserId"));
contactSchema.index({ lastMessageAt: -1 });
export type ContactDoc = HydratedDocument<InferSchemaType<typeof contactSchema>>;
export const Contact = mongoose.model("Contact", contactSchema);

const messageSchema = new Schema({
  contactId: { type: id, ref: "Contact", required: true },
  direction: { type: String, enum: ["in", "out"], required: true },
  kind: { type: String, enum: ["text", "button", "media"], required: true },
  text: { type: String, default: "" },
  options: { type: [String], default: undefined },
  waMessageId: { type: String, default: null },
  botId: { type: id, ref: "Bot", default: null },
  status: { type: String, enum: ["received", "sending", "sent", "delivered", "read", "failed"], required: true },
  error: { type: String, default: null },
  /** Incoming only: false until the bots have dealt with it. */
  handled: { type: Boolean, default: true },
  at: { type: Date, required: true },
});
messageSchema.index({ waMessageId: 1 }, uniqueIfSet("waMessageId"));
messageSchema.index({ contactId: 1, at: -1 });
messageSchema.index({ at: -1 });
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
  contactId: { type: id, ref: "Contact", required: true },
  text: { type: String, required: true },
  seenAt: { type: Date, default: null },
  at: { type: Date, default: Date.now },
});
alertSchema.index({ userId: 1, seenAt: 1, at: -1 });
export const Alert = mongoose.model("Alert", alertSchema);
