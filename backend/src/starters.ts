/** Ready-made bots. The team changes them on the canvas. */
import { newBoxData, type Box, type Flow } from "../../shared/flow.ts";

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

/** Asks what is wrong and where, takes a photo, registers the complaint and tells `userId`. Works as it is. */
export function complaintFlow(userId: string): Flow {
  const options = (...labels: string[]) => labels.map((label, i) => ({ id: `o${i + 1}`, label }));
  const ask = (id: string, no: number, x: number, y: number, data: Partial<Extract<Box, { type: "question" }>["data"]>): Box => ({ id, no, type: "question", position: { x, y }, data: { ...newBoxData("question"), ...data } });
  const areas = options("Weaving", "Dyeing", "Office", "Other");
  const problems = options("Electrical", "Mechanical", "Computer", "Other");
  return {
    boxes: [
      { id: "start", no: 1, type: "start", position: { x: 0, y: 160 }, data: { match: "contains", rows: [{ id: "r1", words: ["complaint", "shikayat", "शिकायत"] }] } },
      ask("area", 2, 340, 60, { text: "We are sorry for the trouble. Which area is it about?", options: areas, saveAs: "area" }),
      ask("machine", 3, 700, 60, { text: "What is the machine number? Write 0 if there is none.", answer: "text", saveAs: "machineNo" }),
      ask("kind", 4, 1060, 60, { text: "What kind of problem is it?", options: problems, saveAs: "category" }),
      ask("issue", 5, 1420, 60, { text: "Please describe the problem in one message.", answer: "text", saveAs: "issue" }),
      ask("withPhoto", 6, 1780, 60, { text: "Do you have a photo of it?", options: options("Yes", "No"), saveAs: "" }),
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
