import { Bell, CornerUpRight, Hand, Hash, HelpCircle, MessageSquareText, Play, Save, Sheet, Split, type LucideIcon } from "lucide-react";
import type { Box, BoxType } from "../../../shared/flow.ts";

export const BOX_INFO: Record<BoxType, { icon: LucideIcon; about: string }> = {
  start: { icon: Play, about: "What sets this bot off" },
  message: { icon: MessageSquareText, about: "Send a text to the party" },
  question: { icon: HelpCircle, about: "Ask, then wait for the answer" },
  check: { icon: Split, about: "Take a different line for each value" },
  save: { icon: Save, about: "Keep something on the contact or in the bot" },
  sheet: { icon: Sheet, about: "Add a row to a Google Sheet" },
  counter: { icon: Hash, about: "Give the next number, such as a complaint number" },
  alert: { icon: Bell, about: "Tell someone in the team" },
  handover: { icon: Hand, about: "Give the chat to a person and stop" },
  goto: { icon: CornerUpRight, about: "Jump to a box that is already there" },
};

/** The contact's own fields, as people know them. */
export const CONTACT_FIELDS: Record<string, string> = { engagement: "Engagement", name: "Name", city: "City", salesAgent: "Sales agent" };

const THREADS = ["--thread-1", "--thread-2", "--thread-3", "--thread-4", "--thread-5"];

/** Each output has its own thread colour, so that a line can be followed across the canvas. */
export function threadOf(output: string, index: number): { colour: string; fallback: boolean } {
  const fallback = output === "noMatch" || output === "noInput" || output === "else";
  return { colour: fallback ? "var(--thread-off)" : output === "next" ? "var(--thread-next)" : `var(${THREADS[index % THREADS.length]})`, fallback };
}

/** One line about boxes that have no text of their own to show. */
export function summaryOf(box: Box, titleOf: (id: string) => string | null, nameOf: (id: string) => string | null): string {
  switch (box.type) {
    case "save": return box.data.field ? `${CONTACT_FIELDS[box.data.field] ?? box.data.field} = ${box.data.value || "(empty)"}` : "Nothing chosen yet";
    case "counter": return box.data.name ? `${box.data.name}: ${box.data.prefix}${"1".padStart(Math.min(box.data.digits || 1, 10), "0")}` : "No counter yet";
    case "sheet": return box.data.tab ? `${box.data.tab}: ${box.data.columns.map((c) => c.header).join(", ") || "no columns yet"}` : "No sheet yet";
    case "goto": return titleOf(box.data.boxId) ?? "No box chosen yet";
    case "alert": return `${box.data.userIds.map((id) => nameOf(id) ?? "someone who left").join(", ") || "Nobody yet"}: ${box.data.text}`;
    case "handover": return box.data.userId ? `To ${nameOf(box.data.userId) ?? "someone who left"}` : "To the team";
    default: return "";
  }
}
