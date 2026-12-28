import { z } from "zod";

const text = z.string().trim().default("");

const Env = z.object({
  PORT: z.coerce.number().default(4000),
  MONGO_URI: z.string().min(1),
  /** Always used, whatever database MONGO_URI names: the link may be shared with another app that has its own "users". */
  MONGO_DB: z.string().regex(/^[\w-]{1,38}$/).default("bsm_automation_bot"),
  JWT_SECRET: z.string().min(32),
  PUBLIC_URL: text,
  /** Set by Render itself. Used when PUBLIC_URL is empty. */
  RENDER_EXTERNAL_URL: text,
  NODE_ENV: text,
  ADMIN_EMAIL: text,
  ADMIN_PASSWORD: text,
  META_ACCESS_TOKEN: text,
  META_PHONE_NUMBER_ID: text,
  /** The WhatsApp Business account, which owns the templates. */
  META_BUSINESS_ACCOUNT_ID: text,
  META_APP_SECRET: text,
  META_VERIFY_TOKEN: text,
  META_API_VERSION: z.string().regex(/^v\d+\.\d+$/).default("v26.0"),
  META_BASE_URL: z.string().default("https://graph.facebook.com"),
  // Render makes secrets with / + and =, which do not belong in a web address.
  COMBOT_WEBHOOK_SECRET: z.string().transform((s) => s.replace(/[^\w-]/g, "")).refine((s) => !s || s.length >= 24, "use at least 24 characters").default(""),
  GOOGLE_SERVICE_ACCOUNT_JSON: text,
  /** Locks the keys that people enter under Connections. */
  CONNECTIONS_KEY: z.string().trim().refine((s) => !s || s.length >= 24, "use at least 24 characters").default(""),
});
export type Env = z.infer<typeof Env>;

export function readEnv(source: Record<string, string | undefined> = process.env): Env {
  // An empty line in a .env file means "not set".
  const given = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== ""));
  const env = Env.safeParse(given);
  if (!env.success) {
    throw new Error("Server settings are wrong:\n" + env.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  }
  return env.data;
}
