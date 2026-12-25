import mongoose from "mongoose";
import { createApp } from "./app.ts";
import { readEnv } from "./env.ts";
import { startJobs } from "./jobs.ts";
import { seed } from "./seed.ts";
import type { Deps } from "./services/conversation.ts";
import { googleAccount } from "./services/sheets.ts";
import { metaSender, noSender } from "./whatsapp/sender.ts";

const env = readEnv();
await mongoose.connect(env.MONGO_URI, { dbName: env.MONGO_DB });
await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
await seed(env);

const deps: Deps = {
  now: () => new Date(),
  phoneNumberId: env.META_PHONE_NUMBER_ID || undefined,
  sender: env.META_ACCESS_TOKEN && env.META_PHONE_NUMBER_ID
    ? metaSender({ token: env.META_ACCESS_TOKEN, phoneNumberId: env.META_PHONE_NUMBER_ID, version: env.META_API_VERSION, baseUrl: env.META_BASE_URL })
    : noSender,
};
const sheets = env.GOOGLE_SERVICE_ACCOUNT_JSON ? googleAccount(env.GOOGLE_SERVICE_ACCOUNT_JSON) : null;

const stopJobs = startJobs(deps, sheets);
const server = createApp({ env, deps, sheets }).listen(env.PORT, () => console.log(`Listening on port ${env.PORT}`));

process.on("SIGTERM", () => {
  stopJobs();
  server.close(async () => {
    await mongoose.disconnect();
    process.exit(0);
  });
});
