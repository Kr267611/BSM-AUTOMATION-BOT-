/** The marketing series: who gets which message, the sending, and what comes back. */
import { isDeepStrictEqual } from "node:util";
import type { QueryFilter } from "mongoose";
import type { ImportResult } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { emptyGroups, GAP_DAYS, GROUPS, MAX_FAILS, NO_NAME, VIEWS, type GroupKey, type Groups, type MarketingHome, type MarketingParty, type MessageRow, type PartyChange, type MessagesAdded, type PartyRow, type View } from "../../../shared/marketing.ts";
import { nextTime } from "../../../shared/schedule.ts";
import { emptyTemplate, isBare, slotsOf, templateProblems, type TemplateContent } from "../../../shared/template.ts";
import { dayText, timeText } from "../engine/dates.ts";
import { HttpError } from "../http.ts";
import { Connection, Contact, Message, Series, Template, Workflow, type ContactDoc, type ContactFields, type MessageDoc, type SeriesFields, type TemplateDoc } from "../models.ts";
import { MetaError, whatNext } from "../whatsapp/graph.ts";
import type { IncomingMessage, StatusUpdate } from "../whatsapp/inbound.ts";
import { NO_WHATSAPP } from "../whatsapp/sender.ts";
import { sendTemplate } from "./campaigns.ts";
import { isDuplicate, setField } from "./contacts.ts";
import type { Deps } from "./conversation.ts";
import { headerOf } from "./n8n.ts";
import { LATE_MS } from "./schedule.ts";
import { connected, submitTemplate, valuesFrom } from "./templates.ts";

type Query = QueryFilter<ContactFields>;
const ID = "main";
const FOOTER = "Reply STOP for no more messages.";
const DAY_MS = 24 * 3600_000;

export const seriesNow = async (): Promise<SeriesFields> => (await Series.findById(ID).lean()) ?? new Series({ _id: ID, groups: emptyGroups() }).toObject();
const change = (set: Partial<SeriesFields>) => Series.updateOne({ _id: ID }, { $set: set, ...("groups" in set ? {} : { $setOnInsert: { groups: emptyGroups() } }) }, { upsert: true });
const nextStart = ({ days, at }: Pick<SeriesFields, "days" | "at">, after: Date) => nextTime({ every: "week", days, at, day: 1 }, after);
const idsIn = (groups: Groups) => [...new Set(GROUPS.flatMap((g) => groups[g].order))];

/* Who is due, and for which message. */

/** The approved messages of each group, in order. */
type Plan = Map<GroupKey, TemplateDoc[]>;
function planOf(groups: Groups, templates: TemplateDoc[]): Plan {
  const usable = new Map(templates.filter((t) => t.status === "Approved" && !misfit(t)).map((t) => [String(t._id), t]));
  return new Map(GROUPS.map((g) => [g, groups[g].order.flatMap((id) => usable.get(id) ?? [])]));
}

/** Why a template cannot be part of the series: there is only the name to put into it. */
function misfit(t: Pick<TemplateDoc, "unsupported" | "content">): string | null {
  return t.unsupported ?? (slotsOf(t.content).length > 1 ? "It has more than one blank. A message here can have one, for the name." : null);
}

/** Null when there is nothing to send. */
function dueQuery(plan: Plan, now: Date): Query | null {
  const groups = [...plan].filter(([, list]) => list.length).map(([g, list]) => ({ "marketing.group": g, "marketing.got": { $not: { $all: list.map((t) => t._id) } } }));
  if (!groups.length) return null;
  return {
    "marketing.ok": true, optedOut: false, engagement: { $nin: ["Hot", "Stop", "Cold"] }, "marketing.fails": { $lt: MAX_FAILS },
    $and: [{ $or: [{ "marketing.lastAt": null }, { "marketing.lastAt": { $lte: new Date(now.getTime() - GAP_DAYS * DAY_MS) } }] }, { $or: groups }],
  } as Query;
}

const VIEW_QUERY: Record<View, object> = {
  all: { "marketing.ok": { $exists: true } }, allowed: { "marketing.ok": true }, reached: { "marketing.sent": { $gt: 0 } }, answered: { "marketing.answeredAt": { $ne: null } },
  Hot: { "marketing.ok": { $exists: true }, engagement: "Hot" }, Stop: { "marketing.ok": { $exists: true }, optedOut: true }, problem: { "marketing.problem": { $ne: null } },
};
export const viewQuery = (view: View, group: GroupKey | null): Query => ({ ...VIEW_QUERY[view], ...(group ? { "marketing.group": group } : {}) }) as Query;
/** What is new comes first where there is something new. */
export const viewSort = (view: View): Record<string, 1 | -1> => (view === "answered" || view === "Hot" ? { "marketing.answeredAt": -1, _id: 1 } : view === "reached" ? { "marketing.lastAt": -1, _id: 1 } : { name: 1, _id: 1 });

export const partyRow = (c: ContactDoc): MarketingParty => {
  const m = c.marketing!;
  return {
    id: String(c._id), name: c.name, phone: c.phone ?? null, greeting: m.greeting, ok: m.ok, group: m.group as GroupKey, engagement: c.engagement ?? null, optedOut: c.optedOut,
    sent: m.sent, lastAt: m.lastAt?.toISOString() ?? null, answer: m.answer, answeredAt: m.answeredAt?.toISOString() ?? null, problem: m.problem ?? null,
  };
};

/* The page. `mine`: the contacts that this person may see. */

export async function marketingHome(mine: Query, deps: Deps): Promise<MarketingHome> {
  const now = deps.now();
  const series = await seriesNow();
  const templates = await Template.find({ _id: { $in: idsIn(series.groups) } });
  const byId = new Map(templates.map((t) => [String(t._id), t]));
  const due = dueQuery(planOf(series.groups, templates), now);
  const [counts, dueNow, done, perGroup, perMessage, statuses, whatsapp, todo] = await Promise.all([
    Promise.all((Object.keys(VIEWS) as View[]).map(async (v) => [v, await Contact.countDocuments({ $and: [mine, viewQuery(v, null)] })] as const)),
    due ? Contact.countDocuments(due) : 0,
    series.runAt ? triedSince(series.runAt) : 0,
    Contact.aggregate<{ _id: GroupKey; n: number }>([{ $match: VIEW_QUERY.all }, { $group: { _id: "$marketing.group", n: { $sum: 1 } } }]),
    Contact.aggregate<{ _id: unknown; n: number }>([{ $match: VIEW_QUERY.reached }, { $unwind: "$marketing.got" }, { $group: { _id: "$marketing.got", n: { $sum: 1 } } }]),
    Message.aggregate<{ _id: string; n: number }>([{ $match: { marketing: true } }, { $group: { _id: "$status", n: { $sum: 1 } } }]),
    Connection.findOne({ kind: "whatsapp" }).lean(),
    todoFor(series, templates, deps),
  ]);
  const inGroup = new Map(perGroup.map((g) => [g._id, g.n])), got = new Map(perMessage.map((m) => [String(m._id), m.n]));
  const reached = (...names: string[]) => statuses.filter((s) => names.includes(s._id)).reduce((n, s) => n + s.n, 0);
  return {
    active: series.active, days: series.days, at: series.at, perDay: series.perDay, nextAt: series.nextAt?.toISOString() ?? null, running: series.runAt ? { done } : null,
    last: series.last && { ...series.last, at: series.last.at.toISOString() }, problem: series.problem, counts: Object.fromEntries(counts) as Record<View, number>, due: dueNow,
    sent: { sent: reached("sent", "delivered", "read"), delivered: reached("delivered", "read"), read: reached("read") },
    groups: Object.fromEntries(GROUPS.map((g) => [g, { about: series.groups[g].about, order: series.groups[g].order.filter((id) => byId.has(id)), parties: inGroup.get(g) ?? 0 }])) as MarketingHome["groups"],
    messages: idsIn(series.groups).flatMap((id) => byId.get(id) ?? []).sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({
      id: String(t._id), name: t.name, status: t.status, reason: t.reason, category: t.category, content: t.content, fileId: t.fileId ? String(t.fileId) : null, parties: got.get(String(t._id)) ?? 0,
    })),
    whatsapp: { connected: deps.sender.ready, broken: whatsapp?.state === "failed" ? whatsapp.error : null, silent: (whatsapp?.state === "working" && whatsapp.details.silent) || null }, todo,
  };
}

/** What stands in the way of sending, in the order in which it is done. */
async function todoFor({ groups }: SeriesFields, templates: TemplateDoc[], deps: Deps): Promise<string[]> {
  const todo: string[] = [];
  if (await Connection.exists({ kind: "whatsapp", state: "failed" })) todo.push("WhatsApp does not work at the moment. Put that right first.");
  if (!(await Contact.exists({ "marketing.ok": true }))) todo.push("No party has permission yet. Pick those that agreed, and set their permission to Yes.");
  const drafts = templates.filter((t) => t.status === "Draft").length, pending = templates.filter((t) => t.status === "Pending").length;
  if (!templates.length) todo.push("There are no messages yet.");
  else if (drafts) todo.push(`${drafts === 1 ? "One message has" : `${drafts} messages have`} not gone to Meta yet. Send ${drafts === 1 ? "it" : "them"} for approval first.`);
  else if (pending) todo.push(`Meta is still checking ${pending === 1 ? "one message" : `${pending} messages`}. Try again when it has approved ${pending === 1 ? "it" : "them"}.`);
  else if (![...planOf(groups, templates).values()].some((list) => list.length)) todo.push("None of the messages can be sent. Open them to see why.");
  if (!deps.sender.ready) todo.push("WhatsApp is not connected yet.");
  const other = await Workflow.findOne({ active: true, "flow.boxes.data.templateId": { $in: templates.map((t) => String(t._id)) } }).select("name").lean();
  if (other) todo.push(`The workflow "${other.name}" sends the same messages. Switch it off first, or parties get them twice.`);
  return todo;
}

async function assertReady(series: SeriesFields, deps: Deps) {
  const todo = await todoFor(series, await Template.find({ _id: { $in: idsIn(series.groups) } }), deps);
  if (todo.length) throw new HttpError(409, todo.join(" "));
}

export async function switchSeries(active: boolean, deps: Deps) {
  const series = await seriesNow();
  if (active) await assertReady(series, deps);
  await change(active ? { active, nextAt: nextStart(series, deps.now()), problem: null } : { active, nextAt: null });
  if (!active) await stopNow();
}

/** Sends to the next parties now, whatever the day. */
export async function sendNow(deps: Deps) {
  const series = await seriesNow();
  if (series.runAt) throw new HttpError(409, "Messages are going out already.");
  await assertReady(series, deps);
  await change({ runAt: deps.now(), problem: null });
}

export async function stopNow() {
  const { runAt } = await seriesNow();
  if (runAt) await endRound(runAt, null);
}

export async function saveTimes(times: Pick<SeriesFields, "days" | "at" | "perDay">, deps: Deps) {
  await change({ ...times, ...((await seriesNow()).active ? { nextAt: nextStart(times, deps.now()) } : {}) });
}

export async function saveGroup(key: GroupKey, about: string, order: string[]) {
  const templates = await Template.find({ _id: { $in: order } });
  for (const id of order) {
    const t = templates.find((x) => String(x._id) === id);
    if (!t) throw new HttpError(422, "One of these messages no longer exists.");
    const problem = misfit(t);
    if (problem) throw new HttpError(422, `"${t.name}" cannot be used here. ${problem}`);
  }
  const { groups } = await seriesNow();
  await change({ groups: { ...groups, [key]: { about, order: [...new Set(order)] } } });
}

/** Sends every draft of the series to Meta. What Meta refuses stays a draft, with the reason in `problems`. */
export async function submitAll(deps: Deps): Promise<{ submitted: number; problems: string[] }> {
  const account = connected(deps.account);
  const done = { submitted: 0, problems: [] as string[] };
  for (const t of await Template.find({ _id: { $in: idsIn((await seriesNow()).groups) }, status: "Draft" }).sort({ name: 1 })) {
    // The page says so before anyone presses the button.
    if (isBare(t)) { t.set({ content: { ...t.content, header: emptyTemplate().header } }); t.markModified("content"); }
    try { await submitTemplate(t, account); done.submitted++; } catch (e) {
      if (!(e instanceof HttpError)) throw e;
      done.problems.push(`${t.name}: ${e.message}`);
    }
  }
  return done;
}

/* The file. */

/** Makes draft templates and puts them into the groups. Under the same name, a draft becomes what the file says, and a template that Meta has stays as it is. */
export async function importMessages({ messages, about, perDay }: { messages: MessageRow[]; about: Partial<Record<GroupKey, string>>; perDay: number | null }): Promise<MessagesAdded> {
  const known = new Map((await Template.find({ name: { $in: messages.map((m) => m.name) } }).sort({ language: -1 })).map((t) => [t.name, t]));
  const contents = new Map<string, TemplateContent>();
  // Everything is checked before the first one is made.
  for (const { name, text, buttons, footer } of messages) {
    const refuse = (why: string) => { throw new HttpError(422, `The message "${name}" does not work. ${why}`); };
    if (contents.has(name)) refuse("Its name is in the file twice.");
    const content: TemplateContent = { ...emptyTemplate(), body: text, footer: footer || FOOTER, buttons: buttons.map((b) => ({ kind: "reply", text: b, value: "" })) };
    content.samples = Object.fromEntries(slotsOf(content).map(({ key }) => [key, NO_NAME]));
    const atMeta = known.get(name)?.status === "Draft" ? undefined : known.get(name);
    const problem = atMeta ? misfit(atMeta) : misfit({ unsupported: null, content }) ?? templateProblems(name, content)[0];
    if (problem) refuse(problem);
    contents.set(name, content);
  }
  let updated = 0;
  for (const [name, t] of known) {
    const content = contents.get(name)!;
    if (t.status !== "Draft" || (!t.fileId && isDeepStrictEqual(JSON.parse(JSON.stringify(t.content)), content))) continue;
    t.set({ content, fileId: null, unsupported: null });
    t.markModified("content");
    await t.save();
    updated++;
  }
  const ids = new Map([...known].map(([name, t]) => [name, String(t._id)]));
  // Lists show the newest first, so the first message is made last.
  for (const { name } of messages.toReversed()) if (!ids.has(name)) ids.set(name, String((await Template.create({ name, language: "en", category: "MARKETING", content: contents.get(name) }))._id));

  const { groups } = await seriesNow();
  for (const g of GROUPS) {
    const order = messages.filter((m) => m.places[g]).sort((a, b) => a.places[g]! - b.places[g]!).map((m) => ids.get(m.name)!);
    groups[g] = { about: about[g] ?? groups[g].about, order: order.length ? order : groups[g].order };
  }
  await change({ groups, ...(perDay ? { perDay } : {}) });
  return { added: messages.length - known.size, updated, kept: known.size - updated };
}

/** Puts parties into the list. Known numbers are updated, what they got so far stays, and nobody who said STOP gets messages again. */
export async function importParties(rows: PartyRow[], now: Date): Promise<ImportResult> {
  const result: ImportResult = { added: 0, updated: 0, same: 0, skipped: [] };
  const byPhone = new Map<string, PartyRow>();
  for (const row of rows) {
    const phone = phoneFrom(row.phone), earlier = phone && byPhone.get(phone);
    if (!phone) result.skipped.push({ row: row.row, reason: row.phone.trim() ? `"${row.phone.trim()}" is not a full number` : "No number" });
    else if (earlier) result.skipped.push({ row: row.row, reason: `Same number as row ${earlier.row}` });
    else byPhone.set(phone, row);
  }
  const known = new Map((await Contact.find({ phone: { $in: [...byPhone.keys()] } })).map((c) => [c.phone!, c]));
  const changed: ContactDoc[] = [];
  for (const [phone, row] of byPhone) {
    const contact = known.get(phone) ?? new Contact({ phone });
    contact.marketing ??= {} as never;
    // An empty cell changes nothing.
    if (row.name) contact.name = row.name;
    if (row.greeting) contact.marketing!.greeting = row.greeting;
    if (row.ok !== undefined) contact.marketing!.ok = row.ok;
    if (row.group) contact.marketing!.group = row.group;
    if (row.status && !contact.optedOut) setField(contact, "engagement", row.status, now);
    if (contact.isNew) result.added++;
    else if (contact.isModified()) result.updated++;
    else { result.same++; continue; }
    changed.push(contact);
  }
  if (changed.length) await Contact.bulkSave(changed, { ordered: false });
  return result;
}

/** A yes also gives parties with failures a new start. Nothing here lifts a STOP. */
export async function changeParties(who: Query, { ok, group, engagement, greeting }: PartyChange): Promise<number> {
  const theirs = { $and: [who, VIEW_QUERY.all] } as Query;
  const set = {
    ...(ok === undefined ? {} : { "marketing.ok": ok, ...(ok ? { "marketing.fails": 0, "marketing.problem": null } : {}) }),
    ...(group ? { "marketing.group": group } : {}), ...(greeting === undefined ? {} : { "marketing.greeting": greeting }),
  };
  let done = Object.keys(set).length ? (await Contact.updateMany(theirs, { $set: set })).matchedCount : 0;
  if (engagement !== undefined) done = (await Contact.updateMany({ $and: [theirs, { optedOut: false }] } as Query, { $set: { engagement: engagement || null } })).matchedCount;
  return done;
}

/* Sending. */

/** Starts the day's sending when its time has come, and carries on with one that is under way. */
export async function runMarketing(deps: Deps, stop: () => boolean = () => false) {
  const now = deps.now();
  const start = await Series.findOne({ _id: ID, active: true, nextAt: { $lte: now } }).lean();
  if (start) {
    const missed = now.getTime() - start.nextAt!.getTime() > LATE_MS;
    // Moving the next start ahead claims this one, so that it never starts twice.
    await Series.updateOne({ _id: ID, active: true, nextAt: start.nextAt }, {
      nextAt: nextStart(start, now), ...(missed ? { problem: `The server was not running on ${dayText(start.nextAt!)} at ${timeText(start.nextAt!)}, so nothing went out that day` } : start.runAt ? {} : { runAt: now, problem: null }),
    });
  }
  const series = await Series.findOne({ _id: ID, runAt: { $ne: null } }).lean();
  if (series) await sendRound(series.runAt!, series, deps, stop);
}

const triedSince = (runAt: Date) => Contact.countDocuments({ "marketing.triedAt": { $gte: runAt } });

async function endRound(runAt: Date, problem: string | null) {
  const [tried, sent] = await Promise.all([triedSince(runAt), Contact.countDocuments({ "marketing.lastAt": { $gte: runAt } })]);
  await Series.updateOne({ _id: ID, runAt }, { runAt: null, last: { at: runAt, sent, failed: Math.max(0, tried - sent) }, problem });
}

async function sendRound(runAt: Date, { perDay, groups }: SeriesFields, deps: Deps, stop: () => boolean) {
  const end = (problem: string | null = null) => endRound(runAt, problem);
  const plan = planOf(groups, await Template.find({ _id: { $in: idsIn(groups) } }));
  while (!stop()) {
    const now = deps.now(), due = dueQuery(plan, now);
    // Switched off or stopped by someone.
    if (!(await Series.exists({ _id: ID, runAt }))) return;
    if (!deps.sender.ready) return end(NO_WHATSAPP);
    if (!due || now.getTime() - runAt.getTime() > LATE_MS || (await triedSince(runAt)) >= perDay) return end();
    // Whose series is running comes first, and who had a problem last.
    const contact = await Contact.findOneAndUpdate({ ...due, "marketing.triedAt": { $not: { $gte: runAt } } } as Query, { $set: { "marketing.triedAt": now } }, { sort: { "marketing.problem": 1, "marketing.sent": -1, _id: 1 }, returnDocument: "after" });
    if (!contact) return end();
    const template = plan.get(contact.marketing!.group as GroupKey)!.find((t) => !contact.marketing!.got.some((id) => t._id.equals(id)))!;
    const next = await sendNext(contact, template, deps);
    if (next === "later") return;
    if (next) return end(next.stop);
  }
}

/** Null: go on with the next party. "later": WhatsApp is busy or out of reach. `stop`: a problem of the whole account. */
async function sendNext(contact: ContactDoc, template: TemplateDoc, deps: Deps): Promise<null | "later" | { stop: string }> {
  const { greeting, lastAt } = contact.marketing!;
  const update = (what: object) => Contact.updateOne({ _id: contact._id }, what);
  const free = (reason: string) => update({ $set: { "marketing.triedAt": null } }).then(() => ({ stop: reason.replace(/\.$/, "") }));
  let header;
  try { header = await headerOf(template, deps); } catch (e) { return free(e instanceof Error ? e.message : "The picture could not be sent"); }

  // Counted before it goes out: should the server stop now, the party misses one message instead of getting it twice.
  await update({ $addToSet: { "marketing.got": template._id }, $inc: { "marketing.sent": 1 }, $set: { "marketing.lastAt": deps.now(), "marketing.problem": null } });
  const takeBack = (more: { set?: object; fails?: number }) => update({ $pull: { "marketing.got": template._id }, $inc: { "marketing.sent": -1, "marketing.fails": more.fails ?? 0 }, $set: { "marketing.lastAt": lastAt ?? null, ...more.set } });
  const { values } = valuesFrom(template.content, Object.fromEntries(slotsOf(template.content).map(({ key }) => [key, greeting || NO_NAME])));
  let sent;
  try { sent = await sendTemplate(contact, template, values, header, { marketing: true, ref: `marketing:${contact._id}:${template._id}` }, deps); } catch (e) {
    // It went out before.
    if (isDuplicate(e)) return null;
    throw e;
  }
  const { message, error } = sent;
  if (!error) return null;
  const reason = message.error!, next = whatNext(error);
  if (next === "failed") {
    // No clear answer from Meta: it may have arrived, so it counts as sent.
    if (!(error instanceof MetaError) || error.code === null) await update({ $set: { "marketing.problem": reason } });
    else { await message.updateOne({ $unset: { ref: 1 } }); await takeBack({ set: { "marketing.problem": reason }, fails: 1 }); }
    return null;
  }
  // It will go out later, so this try does not belong in the chat.
  await message.deleteOne();
  await takeBack(next === "tryAgain" ? { set: { "marketing.problem": reason } } : {});
  return next === "tryAgain" ? "later" : free(reason);
}

/* What comes back. */

/** Any answer means that a person should go on with this party. A STOP is dealt with after this and has the last word. */
export function noteAnswer(contact: ContactDoc, { said, at }: Pick<IncomingMessage, "said" | "at">) {
  if (!contact.marketing?.sent) return;
  contact.marketing.answer = said.text.slice(0, 500) || "(photo, voice note or file)";
  contact.marketing.answeredAt = at;
  if (!contact.optedOut) contact.engagement = "Hot";
}

/** A message that did not arrive is taken back, so that the party can get it the next time. */
export async function noteStatus({ _id, contactId, ref }: MessageDoc, { status, error }: StatusUpdate) {
  if (status === "delivered" || status === "read") { await Contact.updateOne({ _id: contactId, "marketing.fails": { $gt: 0 } }, { $set: { "marketing.fails": 0 } }); return; }
  const templateId = ref?.split(":")[2];
  if (status !== "failed" || !templateId) return;
  await Message.updateOne({ _id }, { $unset: { ref: 1 } });
  await Contact.updateOne({ _id: contactId, "marketing.got": templateId }, { $pull: { "marketing.got": templateId }, $inc: { "marketing.sent": -1, "marketing.fails": 1 }, $set: { "marketing.problem": error ?? "WhatsApp could not deliver it" } });
}
