import mongoose from "mongoose";
import { createApp } from "./app.ts";
import { readEnv } from "./env.ts";
import { startJobs } from "./jobs.ts";
import { WorkflowRun } from "./models.ts";
import { seed } from "./seed.ts";
import { siteUrl } from "./routes/settings.ts";
import { useConnections } from "./services/connections.ts";
import type { Deps } from "./services/conversation.ts";
import { lockWith } from "./services/lock.ts";
import { noSender } from "./whatsapp/sender.ts";

const env = readEnv();
await mongoose.connect(env.MONGO_URI, { dbName: env.MONGO_DB });
await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
// Drops the indexes that an earlier version had.
await WorkflowRun.syncIndexes();
await seed(env);

const deps: Deps = { now: () => new Date(), siteUrl: siteUrl(env), sender: noSender, lock: lockWith(env.CONNECTIONS_KEY) };
await useConnections(env, deps);

const stopJobs = startJobs(env, deps);
const server = createApp({ env, deps }).listen(env.PORT, () => console.log(`Listening on port ${env.PORT}`));

process.on("SIGTERM", () => {
  // A campaign finishes the batch it is sending, so that no message is left in doubt.
  const jobs = stopJobs();
  server.close(async () => {
    await jobs;
    await mongoose.disconnect();
    process.exit(0);
  });
});
