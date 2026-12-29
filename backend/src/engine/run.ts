/**
 * Runs the drawing of a bot or a workflow. It reaches the outside only through `Ports`, so that a live run and a test
 * can use the same code with different effects.
 */
import { MAX_RUNS, outputsOf, sheetIdFrom, WORD_IN_TEXT, type Box, type BoxData, type ComplaintField, type Flow } from "../../../shared/flow.ts";
import { normalise, wordFor } from "../../../shared/words.ts";
import { dayText, endOfWait, readDate, shiftDate, timeText, writeDate } from "./dates.ts";
import { answerWords } from "./incoming.ts";
import { fits, rowsThatFit, type FoundRow } from "./rules.ts";

/** Something a party sent. `replyId` is the ID behind a tapped button. A photo or file has a `link`, and its text is what is written under it. */
export type Said = { kind: "text" | "button" | "media"; text: string; replyId?: string; link?: string };
export type Input = Said | { kind: "noInput" };

/** Where a party is waiting: always at a question box. */
export type State = { boxId: string; tries: number; vars: Record<string, string>; waitMinutes: number | null };
export type Out = { text: string; options?: { id: string; label: string }[] };
/** `phone`: the number of the row's own party, or null when the sheet does not name one. */
export type PartyRow = FoundRow & { phone: string | null };

export interface Ports {
  /** The contact's fields as they are now. */
  fields(): Record<string, string>;
  now(): Date;
  send(out: Out): Promise<void>;
  saveContact(field: string, value: string): Promise<void>;
  nextNumber(counter: string): Promise<number>;
  addSheetRow(row: { spreadsheetId: string; tab: string; cells: { header: string; value: string }[] }): Promise<void>;
  alert(alert: { userIds: string[]; text: string }): Promise<void>;
  handover(userId: string | null): Promise<void>;
  /** Returns the complaint's number. */
  addComplaint(complaint: Record<ComplaintField, string> & { prefix: string; digits: number }): Promise<string>;
  /** Returns why it was not sent, or null. */
  sendTemplate(template: BoxData["template"]): Promise<string | null>;
  /** Stops the run until then; it goes on at the box `next`. False when it goes on at once, as in a test. */
  waitUntil(at: Date, next: string): Promise<boolean>;
  /** All rows of a tab, the headings first. `take`: what they are for. Many runs may look up "first" at the same moment. */
  readSheet(spreadsheetId: string, tab: string, take: "each" | "first"): Promise<string[][]>;
  /** Starts a run at the box `next` for each row. A test returns the row to go on with here. */
  eachRow(rows: PartyRow[], next: string | null): Promise<PartyRow | null>;
  /** Starts a run at the box `next` for each party that fits, and tells how many. `here`: a test goes on with the first of them. */
  eachParty(which: BoxData["people"], next: string | null): Promise<{ count: number; here: boolean }>;
  /** `connectionId`: whose key goes with it. `text` is null when a test left the call out. */
  call(request: { method: string; url: string; headers: Record<string, string>; body: string | null }, connectionId?: string): Promise<{ error: string | null; text: string | null }>;
  /** For a workflow's record: which box comes next, and what a box did. */
  log?: { at(box: Box, vars: Record<string, string>): Promise<void>; did(text: string): void };
}
/** The ports of what a bot or a workflow does not have. validateFlow keeps such boxes out. */
const notHere = async (): Promise<never> => { throw new Error("This box does not work here"); };
export const NOT_IN_BOTS = { sendTemplate: notHere, waitUntil: notHere, readSheet: notHere, eachRow: notHere, eachParty: notHere, call: notHere };
export const NOT_IN_WORKFLOWS = { send: notHere, handover: notHere, addComplaint: notHere };

/** Live bots cannot loop without a question (validateFlow), so this only stops drawings on the test phone. */
const MAX_BOXES = 50;
const RETRY_TEXT = { options: "Please choose one of these options.", photo: "Please send a photo." };

export function startFlow(flow: Flow, output: string, text: string, ports: Ports): Promise<State | null> {
  const start = flow.boxes.find((b) => b.type === "start");
  return start ? run(flow, target(flow, start.id, output), { message: text }, ports) : Promise.resolve(null);
}

/** Runs a workflow from its start, or on from the box `from`. It throws when a box cannot do its work. */
export async function runWorkflow(flow: Flow, from: string | null, vars: Record<string, string>, ports: Ports): Promise<void> {
  const trigger = flow.boxes.find((b) => b.type === "trigger");
  await run(flow, from ?? (trigger ? target(flow, trigger.id, "next") : null), vars, ports);
}

export async function resumeFlow(flow: Flow, state: State, input: Input, ports: Ports): Promise<State | null> {
  const box = question(flow, state);
  if (!box) return null;
  const vars = { ...state.vars };

  if (input.kind === "noInput") return run(flow, target(flow, box.id, "noInput"), vars, ports);

  const answer = answerTo(box, input);
  if (answer) {
    vars.message = answer.value;
    if (box.data.saveAs.trim()) vars[box.data.saveAs.trim()] = answer.value;
    return run(flow, target(flow, box.id, answer.output), vars, ports);
  }

  const tries = state.tries + 1;
  if (tries > box.data.maxRetries) return run(flow, target(flow, box.id, "noMatch"), vars, ports);
  await ports.send({ ...ask(box, vars, ports), text: fill(box.data.retryText.trim() || (box.data.answer === "text" ? box.data.text : RETRY_TEXT[box.data.answer]), vars, ports) });
  return { ...state, tries };
}

/** Whether a message answers the question the party is waiting at. */
export function isAnswer(flow: Flow, state: State, input: Input): boolean {
  const box = question(flow, state);
  return !!box && input.kind !== "noInput" && answerTo(box, input) !== null;
}

type QuestionBox = Extract<Box, { type: "question" }>;

function question(flow: Flow, state: State): QuestionBox | null {
  const box = flow.boxes.find((b) => b.id === state.boxId);
  return box?.type === "question" ? box : null;
}

/** "C-0042" */
export const numbered = (prefix: string, digits: number, n: number) => prefix + String(n).padStart(digits, "0");

const optionId = (box: Box, id: string) => `q:${box.id}:${id}`;

function answerTo(box: QuestionBox, input: Said): { output: string; value: string } | null {
  const text = input.text.trim();
  if (box.data.answer === "text") return input.kind === "text" && text ? { output: "next", value: text } : null;

  if (box.data.answer === "photo") return input.link ? { output: "next", value: input.link } : null;

  const { options } = box.data;
  // A button that one of our questions sent counts only for that question.
  const option = input.replyId?.startsWith("q:")
    ? options.find((o) => optionId(box, o.id) === input.replyId)
    : text ? options.find((o) => normalise(o.label) === normalise(text)) ?? options[/^\d{1,2}$/.test(text) ? Number(text) - 1 : -1] : undefined;
  return option ? { output: `opt:${option.id}`, value: option.label.trim() } : null;
}

function ask(box: QuestionBox, vars: Record<string, string>, ports: Ports): Out {
  const text = fill(box.data.text, vars, ports);
  return box.data.answer !== "options" ? { text } : { text, options: box.data.options.map((o) => ({ id: optionId(box, o.id), label: o.label.trim() })) };
}

/** Where a line leads: a box ID, or null when nothing is connected. */
function target(flow: Flow, boxId: string, output: string): string | null {
  return flow.lines.find((l) => l.source === boxId && l.sourceHandle === output)?.target ?? null;
}

async function run(flow: Flow, from: string | null, vars: Record<string, string>, ports: Ports): Promise<State | null> {
  let next = from;
  for (let i = 0; next && i < MAX_BOXES; i++) {
    const box = flow.boxes.find((b) => b.id === next);
    if (!box) return null;
    await ports.log?.at(box, vars);
    let output = "next";
    switch (box.type) {
      case "start": case "trigger":
        return null;
      case "message":
        await ports.send({ text: fill(box.data.text, vars, ports) });
        break;
      case "question":
        await ports.send(ask(box, vars, ports));
        return { boxId: box.id, tries: 0, vars, waitMinutes: box.data.waitMinutes };
      case "save": {
        const value = fill(box.data.value, vars, ports).trim();
        if (box.data.to === "contact") await ports.saveContact(box.data.field.trim(), value);
        else {
          vars[box.data.field.trim()] = value;
          ports.log?.did(`${box.data.field.trim()} = ${value || "(empty)"}`);
        }
        break;
      }
      case "check": {
        const value = fill(box.data.value, vars, ports);
        output = ruleFor(box.data, value);
        ports.log?.did(`${value.trim() || "(empty)"}: ${outputsOf(box).find((o) => o.id === output)!.label}`);
        break;
      }
      case "counter": {
        const no = numbered(box.data.prefix, box.data.digits, await ports.nextNumber(box.data.name.trim()));
        vars[box.data.saveAs.trim()] = no;
        ports.log?.did(`${box.data.saveAs.trim()} = ${no}`);
        break;
      }
      case "date": {
        const text = fill(box.data.value, vars, ports).trim();
        const from = text ? readDate(text) : ports.now();
        if (!from) throw new Error(`"${text}" is not a date that can be read`);
        const date = writeDate(shiftDate(from, box.data), box.data.style);
        vars[box.data.saveAs.trim()] = date;
        ports.log?.did(`${box.data.saveAs.trim()} = ${date}`);
        break;
      }
      case "template": {
        const values = Object.fromEntries(Object.entries(box.data.values).map(([slot, value]) => [slot, fill(value, vars, ports)]));
        const problem = await ports.sendTemplate({ ...box.data, to: fill(box.data.to, vars, ports).trim(), values });
        if (problem) {
          output = "failed";
          if (!target(flow, box.id, output)) throw new Error(problem);
          ports.log?.did(`Not sent: ${problem}`);
        }
        break;
      }
      case "sheet": {
        const spreadsheetId = sheetIdFrom(box.data.link);
        if (spreadsheetId) {
          const cells = box.data.columns.map((c) => ({ header: c.header.trim(), value: fill(c.value, vars, ports) }));
          await ports.addSheetRow({ spreadsheetId, tab: box.data.tab.trim(), cells });
        }
        break;
      }
      case "wait": {
        const until = fill(box.data.until, vars, ports).trim();
        const at = endOfWait(box.data, until, ports.now());
        const after = target(flow, box.id, output);
        const over = at <= ports.now();
        ports.log?.did(`${over ? "Already over" : "Until"}: ${writeDate(at, "dayTime")}`);
        if (!over && after && await ports.waitUntil(at, after)) return null;
        break;
      }
      case "people": {
        const { count, here } = await ports.eachParty(box.data, target(flow, box.id, output));
        if (!count) { ports.log?.did("Nobody fits now"); output = "none"; break; }
        if (here) break;
        ports.log?.did(count === 1 ? "1 party, with a run of their own" : `${count} parties, each with a run of their own`);
        return null;
      }
      case "read": {
        const { tab, take, party } = box.data;
        const where = box.data.where.map((w) => ({ ...w, a: fill(w.a, vars, ports).trim(), b: fill(w.b, vars, ports).trim() }));
        const rows = rowsThatFit(await ports.readSheet(sheetIdFrom(box.data.link) ?? "", tab.trim(), take), tab.trim(), where);
        if (!rows.length) {
          output = "none";
          ports.log?.did(`No row of "${tab.trim()}" fits`);
          break;
        }
        let row: FoundRow | null = rows[0]!;
        if (take === "each") {
          if (rows.length > MAX_RUNS) throw new Error(`${rows.length} rows fit, but up to ${MAX_RUNS} can start at a time. Add a condition`);
          ports.log?.did(`${rows.length === 1 ? "1 row fits and gets its" : `${rows.length} rows fit, and each gets its`} own run`);
          row = await ports.eachRow(rows.map((r) => ({ ...r, phone: party.trim() ? fill(party, { ...vars, ...r.words }, ports).trim() : null })), target(flow, box.id, output));
          if (!row) return null;
        } else ports.log?.did(`Row ${row.no}: ${wordsText(row.words)}`);
        Object.assign(vars, row.words);
        break;
      }
      case "call": {
        const { method, url, headers, fields, keep, connectionId } = box.data;
        const filled = (pairs: typeof fields) => Object.fromEntries(pairs.map((p) => [p.name.trim(), fill(p.value, vars, ports)]));
        const { error, text } = await ports.call({ method, url: fill(url.trim(), vars, ports, encodeURIComponent), headers: filled(headers), body: method === "GET" ? null : JSON.stringify(filled(fields)) }, connectionId);
        if (error) {
          output = "failed";
          if (!target(flow, box.id, output)) throw new Error(error);
          ports.log?.did(error);
          break;
        }
        const words = answerWords(text ?? "");
        const kept = Object.fromEntries(keep.map((k) => [k.saveAs.trim(), words[wordFor(k.field)] ?? ""]));
        Object.assign(vars, kept);
        if (text !== null) ports.log?.did([wordsText(kept), `It answered: ${text.trim().slice(0, 300) || "(nothing)"}`].filter(Boolean).join(". "));
        break;
      }
      case "goto":
        next = box.data.boxId;
        continue;
      case "alert":
        await ports.alert({ userIds: box.data.userIds, text: fill(box.data.text, vars, ports) });
        break;
      case "handover":
        await ports.handover(box.data.userId);
        return null;
      case "complaint": {
        const { prefix, digits, saveAs, ...texts } = box.data;
        const filled = Object.fromEntries(Object.entries(texts).map(([field, value]) => [field, fill(value, vars, ports).trim()])) as Record<ComplaintField, string>;
        vars[saveAs.trim()] = await ports.addComplaint({ ...filled, prefix, digits });
        break;
      }
    }
    next = target(flow, box.id, output);
  }
  return null;
}

function ruleFor(data: BoxData["check"], value: string): string {
  const rule = data.rules.find((r) => fits(r, value));
  return rule ? `rule:${rule.id}` : "else";
}

export const wordsText = (words: Record<string, string>) => Object.entries(words).map(([word, value]) => `${word} = ${value || "(empty)"}`).join(", ");

/** Puts values in place of {{words}}. The run's own values win over the contact's; an unknown word becomes empty. */
export function fill(text: string, vars: Record<string, string>, ports: Pick<Ports, "fields" | "now">, as = (value: string) => value): string {
  if (!text.includes("{{")) return text;
  const values: Record<string, string> = {
    date: dayText(ports.now()),
    time: timeText(ports.now()),
    ...ports.fields(),
    ...vars,
  };
  return text.replace(WORD_IN_TEXT, (_, word: string) => as(Object.hasOwn(values, word) ? values[word]! : ""));
}
