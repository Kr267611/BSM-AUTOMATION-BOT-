/** Ready-made bots and workflows. The team changes them on the canvas. */
import { newBoxData, type Box, type BoxData, type BoxType, type Flow } from "../../shared/flow.ts";
import { newSchedule } from "../../shared/schedule.ts";

const bare = <T extends BoxType>(id: string, no: number, type: T, x: number, y: number, data: Partial<BoxData[T]> = {}) => ({ id, no, type, position: { x, y }, data: { ...newBoxData(type), ...data } }) as unknown as Box;
const line = (source: string, sourceHandle: string, target: string) => ({ id: `${source}-${sourceHandle}-${target}`, source, sourceHandle, target });

/** Replies for the five buttons of the Rediscover template. The company fills in the [[blanks]]. */
export function rediscoverFlow(): Flow {
  const replies: [button: string, reply: string][] = [
    ["Visit our mill", "You are welcome at our mill.\n\nAddress: [[mill address]]\nTimings: [[days and hours]]\nMap: [[Google Maps link]]"],
    ["Call sales agent", "Your sales agent will be glad to help.\n\n[[agent's name and number]]"],
    ["Call owner", "You can speak to our owner directly.\n\n[[owner's name and number]]"],
    ["Call CRM", "Our customer care team is here for you.\n\n[[CRM name and number]]"],
    ["Not interested", "Noted. We will not send you any more offers. You can still message us here at any time."],
  ];
  const boxes: Box[] = [
    { id: "start", no: 1, type: "start", position: { x: 40, y: 260 }, data: { match: "exact", rows: replies.map(([button], i) => ({ id: `r${i + 1}`, words: [button] })) } },
    ...replies.map(([, text], i): Box => ({ id: `reply${i + 1}`, no: i === 4 ? 7 : i + 2, type: "message", position: { x: i === 4 ? 760 : 420, y: i * 190 }, data: { text } })),
    { id: "stop", no: 6, type: "save", position: { x: 420, y: 760 }, data: { to: "contact", field: "engagement", value: "Stop" } },
    {
      id: "sheet", no: 8, type: "sheet", position: { x: 1120, y: 320 },
      data: { link: "", tab: "Button taps", columns: [["Date", "{{date}}"], ["Time", "{{time}}"], ["Name", "{{name}}"], ["Phone", "{{phone}}"], ["Button", "{{message}}"]].map(([header, value], i) => ({ id: `c${i + 1}`, header: header!, value: value! })) },
    },
  ];
  return {
    boxes,
    lines: [
      ...[1, 2, 3, 4].map((n) => line("start", `row:r${n}`, `reply${n}`)),
      line("start", "row:r5", "stop"),
      line("stop", "next", "reply5"),
      ...[1, 2, 3, 4, 5].map((n) => line(`reply${n}`, "next", "sheet")),
    ],
  };
}

const optionsOf = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));

/** What parties open a chat with. Each is the whole message, so that a "hi" inside a Hindi sentence starts nothing. */
const GREETINGS = [
  "hi", "hii", "hiii", "hello", "helo", "hey", "hi sir", "hello sir", "hi ji", "hello ji", "namaste", "namaste ji", "namaste sir", "namaskar", "नमस्ते", "नमस्कार", "નમસ્તે", "kem cho",
  "jai shree krishna", "jai shri krishna", "jay shree krishna", "ram ram", "radhe radhe", "good morning", "good afternoon", "good evening", "start", "menu",
];

/** Greets, asks what it is about, takes the first facts, then gives the chat to the team and tells `userId`. Works as it is. */
export function welcomeFlow(userId: string): Flow {
  const TEAM = "Our team will reply to you here.";
  const ask = (id: string, no: number, x: number, y: number, text: string, saveAs: string, ...labels: string[]) => bare(id, no, "question", x, y, { text, saveAs, answer: labels.length ? "options" : "text", options: optionsOf(...labels), maxRetries: 1 });
  const say = (id: string, no: number, y: number, text: string) => bare(id, no, "message", 1160, y, { text });
  const tell = (id: string, no: number, y: number, text: string) => bare(id, no, "alert", 1520, y, { userIds: [userId], text });
  return {
    boxes: [
      bare("start", 1, "start", 0, 300, { rows: [{ id: "r1", words: GREETINGS }] }),
      ask("menu", 2, 360, 260, "Hello, and thank you for writing to us. How can we help you?", "", "New job work", "My running order", "Complaint", "Talk to your team"),
      ask("work", 3, 760, -120, "Which work do you need?", "work", "Dyeing", "Printing", "Something else"),
      ask("details", 4, 960, 120, "Which fabric is it, and about how many metres? Please write it in one message.", "details"),
      say("workThanks", 5, -120, `Thank you, we have noted it. ${TEAM}`),
      tell("workTell", 6, -120, "New job work from {{name}}: {{work}}. {{details}}"),
      ask("lot", 7, 760, 300, "Please write your lot number or challan number.", "lotNo"),
      say("lotThanks", 8, 300, `Thank you. ${TEAM}`),
      tell("lotTell", 9, 300, "{{name}} asks about a running order: {{lotNo}}"),
      ask("issue", 10, 560, 560, "We are sorry for the trouble. Please tell us in one message what went wrong.", "issue"),
      bare("register", 11, "complaint", 860, 560, { issue: "{{issue}}" }),
      say("issueThanks", 12, 560, `Your complaint number is {{complaintNo}}. ${TEAM}`),
      tell("issueTell", 13, 560, "New complaint {{complaintNo}} from {{name}}: {{issue}}"),
      say("talk", 14, 780, `Of course. Please write your message. ${TEAM}`),
      tell("talkTell", 15, 780, "{{name}} wants to talk to the team."),
      bare("team", 16, "handover", 1900, 300),
    ],
    lines: [
      line("start", "row:r1", "menu"), line("menu", "opt:o1", "work"), line("menu", "opt:o2", "lot"), line("menu", "opt:o3", "issue"), line("menu", "opt:o4", "talk"), line("menu", "noMatch", "talk"),
      ...[1, 2, 3].map((n) => line("work", `opt:o${n}`, "details")), line("work", "noMatch", "details"), line("details", "next", "workThanks"), line("lot", "next", "lotThanks"),
      line("issue", "next", "register"), line("register", "next", "issueThanks"),
      ...[["workThanks", "workTell"], ["lotThanks", "lotTell"], ["issueThanks", "issueTell"], ["talk", "talkTell"]].flatMap(([thanks, tellBox]) => [line(thanks!, "next", tellBox!), line(tellBox!, "next", "team")]),
    ],
  };
}

/** Asks what is wrong and where, takes a photo, registers the complaint and tells `userId`. Works as it is. */
export function complaintFlow(userId: string): Flow {
  const ask = (id: string, no: number, x: number, y: number, data: Partial<Extract<Box, { type: "question" }>["data"]>): Box => ({ id, no, type: "question", position: { x, y }, data: { ...newBoxData("question"), ...data } });
  const areas = optionsOf("Weaving", "Dyeing", "Office", "Other");
  const problems = optionsOf("Electrical", "Mechanical", "Computer", "Other");
  return {
    boxes: [
      { id: "start", no: 1, type: "start", position: { x: 0, y: 160 }, data: { match: "contains", rows: [{ id: "r1", words: ["complaint", "shikayat", "शिकायत"] }] } },
      ask("area", 2, 340, 60, { text: "We are sorry for the trouble. Which area is it about?", options: areas, saveAs: "area" }),
      ask("machine", 3, 700, 60, { text: "What is the machine number? Write 0 if there is none.", answer: "text", saveAs: "machineNo" }),
      ask("kind", 4, 1060, 60, { text: "What kind of problem is it?", options: problems, saveAs: "category" }),
      ask("issue", 5, 1420, 60, { text: "Please describe the problem in one message.", answer: "text", saveAs: "issue" }),
      ask("withPhoto", 6, 1780, 60, { text: "Do you have a photo of it?", options: optionsOf("Yes", "No"), saveAs: "" }),
      ask("photo", 7, 2140, -60, { text: "Please send the photo now.", answer: "photo", saveAs: "photo", maxRetries: 1 }),
      { id: "register", no: 8, type: "complaint", position: { x: 2500, y: 120 }, data: { ...newBoxData("complaint"), area: "{{area}}", machineNo: "{{machineNo}}", category: "{{category}}", issue: "{{issue}}", photo: "{{photo}}" } },
      { id: "thanks", no: 9, type: "message", position: { x: 2860, y: 120 }, data: { text: "Thank you, {{name}}. Your complaint number is {{complaintNo}}. Our team will look into it." } },
      { id: "tell", no: 10, type: "alert", position: { x: 3220, y: 120 }, data: { userIds: [userId], text: "New complaint {{complaintNo}} from {{name}}: {{area}}, machine {{machineNo}}, {{category}}. {{issue}}" } },
    ],
    lines: [
      line("start", "row:r1", "area"), ...areas.map((o) => line("area", `opt:${o.id}`, "machine")), line("machine", "next", "kind"), ...problems.map((o) => line("kind", `opt:${o.id}`, "issue")),
      line("issue", "next", "withPhoto"), line("withPhoto", "opt:o1", "photo"), line("withPhoto", "opt:o2", "register"), line("withPhoto", "noMatch", "register"), line("photo", "next", "register"), line("photo", "noMatch", "register"),
      line("register", "next", "thanks"), line("thanks", "next", "tell"),
    ],
  };
}

export const workflowStarters: Record<"empty" | "bands" | "closed" | "reminder", () => Flow> = {
  empty: () => ({ boxes: [bare("start", 1, "trigger", 80, 160)], lines: [] }),

  /** Another program sends a score. Each band of scores gets its own template. */
  bands: () => ({
    boxes: [
      bare("start", 1, "trigger", 0, 200, { party: "{{phone}}", fields: [["phone", "9800000001"], ["name", "Ravi"], ["score", "35"], ["date", "2026-12-20"]].map(([name, example], i) => ({ id: `f${i + 1}`, name: name!, example: example! })) }),
      bare("until", 2, "date", 340, 200, { value: "{{date}}", way: "after", amount: 6, unit: "days", saveAs: "untilDate" }),
      bare("bands", 3, "check", 680, 180, { value: "{{score}}", rules: [{ id: "r1", op: "atMost", a: "20", b: "" }, { id: "r2", op: "between", a: "20", b: "50" }, { id: "r3", op: "atLeast", a: "50", b: "" }] }),
      ...[1, 2, 3].map((n) => bare(`send${n}`, n + 3, "template", 1060, (n - 1) * 210)),
    ],
    lines: [line("start", "next", "until"), line("until", "next", "bands"), ...[1, 2, 3].map((n) => line("bands", `rule:r${n}`, `send${n}`))],
  }),

  /** The party hears that their complaint is closed. If the message cannot go out, the team is told. */
  closed: () => ({
    boxes: [
      bare("start", 1, "trigger", 0, 160, { on: "complaint.closed" }),
      bare("send", 2, "template", 340, 140),
      bare("tell", 3, "alert", 720, 220, { text: "Please call {{name}}: complaint {{complaintNo}} is closed, but the message did not reach them." }),
    ],
    lines: [line("start", "next", "send"), line("send", "failed", "tell")],
  }),

  /** Every day, each party in a sheet who has not paid gets a template. Two days later the team hears who still has not. */
  reminder: () => {
    const columns = ["Name", "Phone", "Amount", "Due date", "Status"];
    return {
      boxes: [
        bare("start", 1, "trigger", 0, 160, { on: "time", when: newSchedule() }),
        bare("rows", 2, "read", 340, 140, { columns, party: "{{Phone}}", where: [{ id: "w1", column: "Status", op: "not", a: "Paid", b: "" }, { id: "w2", column: "Due date", op: "equals", a: "{{date}}", b: "" }] }),
        bare("send", 3, "template", 700, 140),
        bare("wait", 4, "wait", 1060, 140, { amount: 2, at: "10:00" }),
        bare("again", 5, "read", 1400, 140, { take: "first", columns, where: [{ id: "w1", column: "Phone", op: "equals", a: "{{Phone}}", b: "" }, { id: "w2", column: "Due date", op: "equals", a: "{{Due_date}}", b: "" }, { id: "w3", column: "Status", op: "not", a: "Paid", b: "" }] }),
        bare("tell", 6, "alert", 1760, 140, { text: "Please call {{Name}} on {{Phone}}: {{Amount}} was due on {{Due_date}} and is still open." }),
      ],
      lines: [line("start", "next", "rows"), line("rows", "next", "send"), line("send", "next", "wait"), line("send", "failed", "wait"), line("wait", "next", "again"), line("again", "next", "tell")],
    };
  },
};
