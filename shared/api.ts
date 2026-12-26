/** What the server answers, for both sides. Dates are ISO texts. */
import type { BoxType, Flow, Problem, StartMatch } from "./flow.ts";

export type Role = "Admin" | "MIS" | "Sales" | "CRM";
export type Person = { id: string; name: string; email: string; phone: string | null; role: Role; active: boolean };
export type PersonName = { id: string; name: string; role: Role };

/** `starts`: the words of each row of the start box. `uses`: the kinds of box in the bot. */
export type BotRow = { id: string; name: string; active: boolean; match: StartMatch; starts: string[][]; uses: BoxType[]; errors: number; updatedAt: string };
export type BotFull = { id: string; name: string; active: boolean; flow: Flow; version: number };

export type ContactRow = {
  id: string; name: string; phone: string | null; city: string; salesAgent: string; engagement: string | null; optedOut: boolean;
  custom: Record<string, string>; assignedTo: string | null; handedOver: boolean; lastMessage: string; lastMessageAt: string | null;
};
export type ContactPage = { items: ContactRow[]; more: boolean };
export type ChatMessage = {
  id: string; direction: "in" | "out"; kind: "text" | "button" | "media"; text: string; options: string[]; status: string; error: string | null; at: string;
};
export type Chat = { contact: ContactRow; messages: ChatMessage[] };

/** `contactId` is null when this person may not open the chat. */
export type AlertRow = { id: string; text: string; contactId: string | null; contactName: string; at: string };
export type Home = {
  today: { received: number; sent: number; failed: number };
  /** Last 7 days. `row`: the row of the start box that this button is in, if a bot has it. */
  taps: { text: string; count: number; people: number; row: number | null }[];
  alerts: AlertRow[];
  /** Only for Admin and MIS. */
  system: { liveBots: number; sendingReady: boolean; stuckRows: number; stuckReason: string | null } | null;
};

export type Settings = {
  meta: { webhookUrl: string; verifyToken: string | null; missing: string[] };
  combot: { webhookUrl: string | null };
  google: { email: string | null };
  rows: { waiting: number; failed: number; error: string | null };
};
export type WebhookCall = { id: string; source: "meta" | "combot"; status: "new" | "done" | "notUnderstood" | "failed"; error: string | null; at: string; raw: unknown };

export type ApiError = { error: string; problems?: Problem[] };
