import bcrypt from "bcryptjs";
import type { Env } from "./env.ts";
import { Bot, Counter, User } from "./models.ts";
import { rediscoverFlow } from "./starters.ts";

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
