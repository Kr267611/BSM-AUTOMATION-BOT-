import { Activity, type UserDoc } from "../models.ts";

/** Writes down what someone did. `path`: the page in the app where it can be seen. */
export async function record(user: UserDoc, text: string, path: string | null = null) {
  await Activity.create({ userId: user._id, who: user.name, text: text.slice(0, 500), path });
}
