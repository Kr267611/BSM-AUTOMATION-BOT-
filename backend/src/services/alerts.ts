import { Alert, Contact, User, type ContactDoc } from "../models.ts";
import { windowOpen } from "./contacts.ts";
import type { Deps } from "./conversation.ts";
import { sendText, type Log } from "./outbox.ts";

/** `about`: the party that the alert is about, if there is one. */
export async function alertTeam({ userIds, text }: { userIds: string[]; text: string }, about: ContactDoc | null, by: Pick<Log, "botId" | "workflowId">, deps: Deps) {
  for (const user of await User.find({ _id: { $in: userIds }, active: true })) {
    await Alert.create({ userId: user._id, contactId: about?._id ?? null, text: text.trim() || "(no text)", at: deps.now() });
    // Free text reaches a team member only if they wrote to this number within 24 hours. The app shows every alert.
    const theirs = user.phone ? await Contact.findOne({ phone: user.phone }) : null;
    if (theirs && windowOpen(theirs, deps.now())) await sendText(theirs, { text }, by, deps);
  }
}
