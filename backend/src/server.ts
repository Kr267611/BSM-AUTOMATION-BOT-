import mongoose from "mongoose";
import { createApp } from "./app.ts";
import { readEnv } from "./env.ts";
import { startJobs } from "./jobs.ts";
import { WorkflowRun } from "./models.ts";
import { seed } from "./seed.ts";
import { siteUrl } from "./routes/settings.ts";
import type { Deps } from "./services/conversation.ts";
import { googleAccount } from "./services/sheets.ts";
import { metaAccount } from "./whatsapp/account.ts";
import { metaSender, noSender } from "./whatsapp/sender.ts";

const env = readEnv();
await mongoose.connect(env.MONGO_URI, { dbName: env.MONGO_DB });
await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
// Drops the indexes that an earlier version had.
await WorkflowRun.syncIndexes();
await seed(env);

const meta = env.META_ACCESS_TOKEN && env.META_PHONE_NUMBER_ID
  ? { token: env.META_ACCESS_TOKEN, phoneNumberId: env.META_PHONE_NUMBER_ID, version: env.META_API_VERSION, baseUrl: env.META_BASE_URL }
  : null;
const sheets = env.GOOGLE_SERVICE_ACCOUNT_JSON ? googleAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON) : null;
const deps: Deps = {
  now: () => new Date(),
  phoneNumberId: env.META_PHONE_NUMBER_ID || undefined,
  siteUrl: siteUrl(env),
  sender: meta ? metaSender(meta) : noSender,
  account: meta && metaAccount({ ...meta, businessId: env.META_BUSINESS_ACCOUNT_ID }),
  sheets: sheets?.client,
};

const stopJobs = startJobs(deps, sheets);
const server = createApp({ env, deps, sheets }).listen(env.PORT, () => console.log(`Listening on port ${env.PORT}`));

process.on("SIGTERM", () => {
  // A campaign finishes the batch it is sending, so that no message is left in doubt.
  const jobs = stopJobs();
  server.close(async () => {
    await jobs;
    await mongoose.disconnect();
    process.exit(0);
  });
});
