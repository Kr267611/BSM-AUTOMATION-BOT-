import bcrypt from "bcryptjs";
import type { Box, Flow } from "../../shared/flow.ts";
import type { Env } from "./env.ts";
import { Bot, Counter, User } from "./models.ts";

/** Runs at every start, and does something only on the first. */
export async function seed(env: Env) {
  if (!(await User.exists({}))) {
    if (!env.ADMIN_EMAIL || env.ADMIN_PASSWORD.length < 10) {
      console.warn("Nobody can log in yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (10 characters or more) and start again.");
    } else {
      await User.create({ name: "Admin", email: env.ADMIN_EMAIL, role: "Admin", passwordHash: await bcrypt.hash(env.ADMIN_PASSWORD, 10) });
    }
  }
  // Remembered separately, so that a deleted example does not come back.
  const done = "setup:rediscover";
  if (await Counter.exists({ _id: done })) return;
  await Counter.create({ _id: done, value: 1 });
  await Bot.create({ name: "Rediscover replies", flow: rediscoverFlow() });
}

/** Replies for the five buttons of the Rediscover template. The company fills in the [[blanks]]. */
function rediscoverFlow(): Flow {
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
  const line = (source: string, sourceHandle: string, target: string) => ({ id: `${source}-${sourceHandle}-${target}`, source, sourceHandle, target });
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
