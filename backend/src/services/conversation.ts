/** Live chats: what happens when a party writes, taps or stays silent. */
import type { Flow } from "../../../shared/flow.ts";
import { normalise } from "../../../shared/words.ts";
import { pickNext } from "../engine/pick.ts";
import { NOT_IN_BOTS, resumeFlow, startFlow, type Ports, type State } from "../engine/run.ts";
import { Bot, Contact, Message, Receiver, Session, SheetRow, User, type ContactDoc, type MessageDoc } from "../models.ts";
import type { Account } from "../whatsapp/account.ts";
import type { IncomingMessage, StatusUpdate } from "../whatsapp/inbound.ts";
import type { Sender } from "../whatsapp/sender.ts";
import { alertTeam } from "./alerts.ts";
import { addComplaint, nextNumber } from "./complaints.ts";
import { fieldsOf, findOrCreateContact, isDuplicate, optOut, saveValue, touch, WINDOW_MS } from "./contacts.ts";
import type { Answer, CallRequest } from "./callOut.ts";
import { priceOf } from "./costs.ts";
import { keepFile } from "./files.ts";
import { contactData, leftToN8n, tell } from "./hooks.ts";
import { noteAnswer, noteStatus } from "./marketing.ts";
import { sendText } from "./outbox.ts";
import type { Lock } from "./lock.ts";
import type { googleAccount, SheetsClient } from "./sheets.ts";

/** Connections can change while the server runs, so read them from here each time. */
export interface Deps {
  sender: Sender;
  /** Null when no WhatsApp connection is set up. */
  account?: Account | null;
  /** The address of this app, for links in Google Sheets. */
  siteUrl?: string;
  now: () => Date;
  /** Google Sheets, or nothing while it is not connected. */
  sheets?: SheetsClient | null;
  /** Whom a sheet must be shared with. */
  sheetsEmail?: string | null;
  /** What Meta signs its calls with. */
  appSecret?: string;
  /** Null while the server has no CONNECTIONS_KEY. */
  lock?: Lock | null;
  /** Opens a Google key file. Only the tests put something else here. */
  google?: typeof googleAccount;
  /** Calls another program. Only the tests put something else here. */
  callOut?: (call: CallRequest) => Promise<Answer>;
  /** Our number's ID at Meta. Calls about other numbers on the account are skipped. */
  phoneNumberId?: string;
}

/** "Stop promotions" is the text of WhatsApp's own opt-out button, "Not interested" the one on our marketing messages. */
const STOP_WORDS = ["stop", "stop promotions", "unsubscribe", "not interested"];

export function handleMessage(e: IncomingMessage, deps: Deps): Promise<void> {
  return inOrder(e.waUserId ?? e.phone ?? e.id, async () => {
    const contact = await findOrCreateContact(e);
    const message = await logIncoming(contact, e);
    if (!message) return;

    // A voice note is no answer to "send a photo".
    const said = e.file && !e.file.mime.startsWith("audio/") ? { ...e.said, link: fileLink(String(message._id), deps) } : e.said;
    await noteReply(contact, e);
    noteAnswer(contact, e);
    const before = contact.lastInboundAt ?? null;
    if (!before || e.at > before) contact.lastInboundAt = e.at;
    let replied = false;
    const watched: Deps = { ...deps, sender: { ...deps.sender, send: async (to, out) => { const done = await deps.sender.send(to, out); replied = true; return done; } } };
    try {
      if (deps.now().getTime() - e.at.getTime() < WINDOW_MS) await answer(contact, { ...e, said }, before, watched);
    } catch (error) {
      // The call is tried again later. Once a reply has gone out, that would send it a second time.
      if (replied) await Message.updateOne({ _id: message._id }, { handled: true });
      console.error("bot", error);
      throw error;
    }

    await touch(contact, e.said.text || "(photo, voice note or file)", e.at);
    await Contact.updateOne({ _id: contact._id }, { $inc: { unread: 1 } });
    await Message.updateOne({ _id: message._id }, { handled: true });
    await tell("message.received", { kind: e.said.kind, text: e.said.text, chat: `${deps.siteUrl ?? ""}/chats/${contact._id}`, contact: contactData(contact) });
  });
}

/** A link to the photo or file of a message. It opens for people who are logged in. */
const FILE_PATH = "/api/files/";
const fileLink = (messageId: string, deps: Deps) => `${deps.siteUrl ?? ""}${FILE_PATH}${messageId}`;
export const messageIdIn = (link: string) => (link.includes(FILE_PATH) ? /[a-f0-9]{24}$/.exec(link.trim())?.[0] ?? null : null);

/** Whoever writes within three days of a campaign's message is counted as answering it. */
const ANSWER_MS = 3 * WINDOW_MS;

async function noteReply(contact: ContactDoc, e: IncomingMessage) {
  const ours = { contactId: contact._id, campaignId: { $ne: null } };
  const answered = (e.replyTo ? await Message.findOne({ ...ours, waMessageId: e.replyTo }) : null)
    ?? await Message.findOne({ ...ours, status: { $ne: "failed" }, at: { $gte: new Date(e.at.getTime() - ANSWER_MS), $lte: e.at } }).sort({ at: -1 });
  if (!answered) return;
  const receiver = { campaignId: answered.campaignId, contactId: contact._id };
  await Receiver.updateOne({ ...receiver, repliedAt: null }, { repliedAt: e.at, reply: e.said.text.slice(0, 500) || "(photo, voice note or file)" });
  if (e.said.kind === "button") await Receiver.updateOne({ ...receiver, tapped: "" }, { tapped: e.said.text });
}

/** Null when this message was dealt with before: WhatsApp repeats a delivery it thinks we missed. */
async function logIncoming(contact: ContactDoc, e: IncomingMessage): Promise<MessageDoc | null> {
  const seen = await Message.findOne({ waMessageId: e.id });
  if (seen) return seen.handled ? null : seen;
  try {
    return await Message.create({ contactId: contact._id, direction: "in", kind: e.said.kind, text: e.said.text, file: e.file ? { waId: e.file.waId, mime: e.file.mime, name: e.file.name } : null, waMessageId: e.id, status: "received", handled: false, at: e.at });
  } catch (error) {
    if (isDuplicate(error)) return null;
    throw error;
  }
}

async function answer(contact: ContactDoc, e: IncomingMessage, before: Date | null, deps: Deps) {
  const now = deps.now();
  const bots = (await Bot.find({ active: true }).sort({ createdAt: 1 }).lean()).map((b) => ({ id: String(b._id), flow: b.flow }));
  const session = await Session.findOne({ contactId: contact._id }).lean();
  let current = session && session.until > now ? { botId: String(session.botId), state: session.state } : null;

  const stopping = STOP_WORDS.includes(normalise(e.said.text));
  if (stopping) {
    optOut(contact, now);
    await contact.save();
    await Session.deleteOne({ contactId: contact._id });
    current = null;
  }

  if (e.said.kind === "button" && e.replyTo && await leftToN8n(e.replyTo)) return;

  const next = pickNext(bots, current, e.said, {
    firstOfDay: !before || indianDay(before) < indianDay(e.at),
    // Someone who says STOP gets a bot's reply only when that bot is made for the word.
    handedOver: stopping || (!!contact.handoverUntil && contact.handoverUntil > now),
  });
  if (next.kind === "none") return;
  const bot = bots.find((b) => b.id === (next.kind === "start" ? next.botId : current!.botId))!;
  const ports = livePorts(contact, bot.id, deps);
  const state = next.kind === "start"
    ? await startFlow(bot.flow, next.output, e.said.text, ports)
    : await resumeFlow(bot.flow, current!.state, e.said, ports);
  await keepPlace(contact, bot.id, state, now);
}

/** Runs the "No reply" line of every question whose time is up. */
export async function endWaits(deps: Deps, now = deps.now()) {
  const at: Deps = { ...deps, now: () => now };
  for (const s of await Session.find({ until: { $lte: now } }).lean()) {
    const contact = await Contact.findById(s.contactId);
    await inOrder(contact?.waUserId ?? contact?.phone ?? String(s.contactId), async () => {
      // Taking the session away first makes sure that only one run deals with it.
      const mine = await Session.findOneAndDelete({ _id: s._id, until: s.until }).lean();
      if (!mine || !contact || mine.state.waitMinutes === null) return;
      const bot = await Bot.findOne({ _id: mine.botId, active: true }).lean();
      if (!bot) return;
      const state = await resumeFlow(bot.flow as Flow, mine.state, { kind: "noInput" }, livePorts(contact, String(bot._id), at));
      await keepPlace(contact, String(bot._id), state, now);
    });
  }
}

async function keepPlace(contact: ContactDoc, botId: string, state: State | null, now: Date) {
  if (!state) {
    await Session.deleteOne({ contactId: contact._id });
    return;
  }
  // A minute before the 24-hour window closes, so that the "No reply" message can still go out.
  const windowEnd = contact.lastInboundAt!.getTime() + WINDOW_MS - 60_000;
  const wait = state.waitMinutes === null ? Infinity : now.getTime() + state.waitMinutes * 60_000;
  await Session.replaceOne({ contactId: contact._id }, { contactId: contact._id, botId, state, until: new Date(Math.min(wait, windowEnd)) } as never, { upsert: true });
}

function livePorts(contact: ContactDoc, botId: string, deps: Deps): Ports {
  return {
    fields: () => fieldsOf(contact),
    now: deps.now,
    send: async (out) => { await sendText(contact, out, { botId }, deps); },
    async saveContact(field, value) {
      await saveValue(contact, field, value, deps.now());
      await tell("contact.changed", contactData(contact));
    },
    nextNumber,
    async addSheetRow(row) { await SheetRow.create(row); },
    alert: (alert) => alertTeam(alert, contact, { botId }, deps),
    async handover(userId) {
      const user = userId ? await User.findOne({ _id: userId, active: true }) : null;
      if (user) contact.assignedTo = user._id;
      contact.handoverUntil = new Date(deps.now().getTime() + WINDOW_MS);
      await contact.save();
    },
    async addComplaint({ photo, ...complaint }) {
      const photoId = messageIdIn(photo);
      // Without our own copy, the photo would be gone in some days. The complaint counts even when that fails.
      if (photoId) await keepFile(photoId, deps.account).catch((e) => console.error("complaint photo", e));
      return (await addComplaint(contact, { ...complaint, photoId })).no;
    },
    ...NOT_IN_BOTS,
  };
}

const RANK = { received: 0, sending: 0, sent: 1, delivered: 2, read: 3, failed: 4 };

/** Updates can arrive in any order, so a message only ever moves forward. */
export async function handleStatus(e: StatusUpdate) {
  const earlier = (Object.keys(RANK) as (keyof typeof RANK)[]).filter((s) => RANK[s] < RANK[e.status] && !(e.status === "failed" && s === "read"));
  const moved = await Message.findOneAndUpdate({ waMessageId: e.id, direction: "out", status: { $in: earlier } }, { status: e.status, error: e.error });
  if (moved?.campaignId) await Receiver.updateOne({ campaignId: moved.campaignId, contactId: moved.contactId }, { status: e.status, error: e.error });
  if (moved?.marketing) await noteStatus(moved, e);
  // WhatsApp charges for messages that arrive.
  if (e.billing && (e.status === "delivered" || e.status === "read")) await Message.updateOne({ waMessageId: e.id, cost: null }, { billedAs: e.billing.kind, cost: await priceOf(e.billing) });
}

function indianDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(at);
}

const queues = new Map<string, Promise<unknown>>();

/** Runs the jobs of one party, or of anything else with a name, one after the other, in the order they came. Works within one server process. */
export function inOrder(key: string, job: () => Promise<void>): Promise<void> {
  const mine = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(job);
  queues.set(key, mine);
  const clear = () => { if (queues.get(key) === mine) queues.delete(key); };
  mine.then(clear, clear);
  return mine;
}
