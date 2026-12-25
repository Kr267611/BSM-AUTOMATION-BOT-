/**
 * Runs a bot's drawing. It reaches the outside only through `Ports`, so that a live chat and the test phone can run the
 * same code with different effects.
 */
import { sheetIdFrom, WORD_IN_TEXT, type Box, type BoxData, type Flow } from "../../../shared/flow.ts";
import { normalise } from "../../../shared/words.ts";
import { hasWords } from "./match.ts";

/** Something a party sent. `replyId` is the ID behind a tapped button; `text` is empty for a photo or voice note. */
export type Said = { kind: "text" | "button" | "media"; text: string; replyId?: string };
export type Input = Said | { kind: "noInput" };

/** Where a party is waiting: always at a question box. */
export type State = { boxId: string; tries: number; vars: Record<string, string>; waitMinutes: number | null };
export type Out = { text: string; options?: { id: string; label: string }[] };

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
}

/** Live bots cannot loop without a question (validateFlow), so this only stops drawings on the test phone. */
const MAX_BOXES = 50;
const RETRY_TEXT = "Please choose one of these options.";

export function startFlow(flow: Flow, output: string, text: string, ports: Ports): Promise<State | null> {
  const start = flow.boxes.find((b) => b.type === "start");
  return start ? run(flow, target(flow, start.id, output), { message: text }, ports) : Promise.resolve(null);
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
  await ports.send({ ...ask(box, vars, ports), text: fill(box.data.retryText.trim() || (box.data.answer === "options" ? RETRY_TEXT : box.data.text), vars, ports) });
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

const optionId = (box: Box, id: string) => `q:${box.id}:${id}`;

function answerTo(box: QuestionBox, input: Said): { output: string; value: string } | null {
  const text = input.text.trim();
  if (box.data.answer === "text") return input.kind === "text" && text ? { output: "next", value: text } : null;

  const { options } = box.data;
  // A button that one of our questions sent counts only for that question.
  const option = input.replyId?.startsWith("q:")
    ? options.find((o) => optionId(box, o.id) === input.replyId)
    : text ? options.find((o) => normalise(o.label) === normalise(text)) ?? options[/^\d{1,2}$/.test(text) ? Number(text) - 1 : -1] : undefined;
  return option ? { output: `opt:${option.id}`, value: option.label.trim() } : null;
}

function ask(box: QuestionBox, vars: Record<string, string>, ports: Ports): Out {
  const text = fill(box.data.text, vars, ports);
  return box.data.answer === "text" ? { text } : { text, options: box.data.options.map((o) => ({ id: optionId(box, o.id), label: o.label.trim() })) };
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
    let output = "next";
    switch (box.type) {
      case "start":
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
        else vars[box.data.field.trim()] = value;
        break;
      }
      case "check":
        output = ruleFor(box.data, fill(box.data.value, vars, ports));
        break;
      case "counter":
        vars[box.data.saveAs.trim()] = box.data.prefix + String(await ports.nextNumber(box.data.name.trim())).padStart(box.data.digits, "0");
        break;
      case "sheet": {
        const spreadsheetId = sheetIdFrom(box.data.link);
        if (spreadsheetId) {
          const cells = box.data.columns.map((c) => ({ header: c.header.trim(), value: fill(c.value, vars, ports) }));
          await ports.addSheetRow({ spreadsheetId, tab: box.data.tab.trim(), cells });
        }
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
    }
    next = target(flow, box.id, output);
  }
  return null;
}

function ruleFor(data: BoxData["check"], raw: string): string {
  const value = raw.trim();
  const said = normalise(value);
  const rule = data.rules.find((r) => {
    switch (r.op) {
      case "empty": return value === "";
      case "equals": return value !== "" && said === normalise(r.a);
      case "contains": return value !== "" && hasWords(said, normalise(r.a));
      case "between": {
        const [n, a, b] = [Number(value), Number(r.a), Number(r.b)];
        return value !== "" && n >= Math.min(a, b) && n <= Math.max(a, b);
      }
    }
  });
  return rule ? `rule:${rule.id}` : "else";
}

/** Puts values in place of {{words}}. The bot's own values win over the contact's; an unknown word becomes empty. */
function fill(text: string, vars: Record<string, string>, ports: Ports): string {
  if (!text.includes("{{")) return text;
  const at = ports.now();
  const inIndia = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...options }).format(at);
  const values: Record<string, string> = {
    date: inIndia({ day: "numeric", month: "short", year: "numeric" }),
    time: inIndia({ hour: "numeric", minute: "2-digit", hour12: true }),
    ...ports.fields(),
    ...vars,
  };
  return text.replace(WORD_IN_TEXT, (_, word: string) => (Object.hasOwn(values, word) ? values[word]! : ""));
}
