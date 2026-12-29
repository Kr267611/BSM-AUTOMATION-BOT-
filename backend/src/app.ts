import { existsSync } from "node:fs";
import path from "node:path";
import compression from "compression";
import express from "express";
import helmet from "helmet";
import mongoose from "mongoose";
import type { Env } from "./env.ts";
import { errorHandler, HttpError } from "./http.ts";
import { authRoutes } from "./routes/auth.ts";
import { botRoutes } from "./routes/bots.ts";
import { campaignRoutes } from "./routes/campaigns.ts";
import { chatRoutes, messageFileRoutes, savedReplyRoutes } from "./routes/chats.ts";
import { complaintRoutes } from "./routes/complaints.ts";
import { connectionRoutes } from "./routes/connections.ts";
import { contactRoutes } from "./routes/contacts.ts";
import { uploadRoutes } from "./routes/files.ts";
import { homeRoutes } from "./routes/home.ts";
import { marketingRoutes } from "./routes/marketing.ts";
import { n8nCalls, n8nRoutes } from "./routes/n8n.ts";
import { activityRoutes, costRoutes } from "./routes/reports.ts";
import { setRoutes } from "./routes/sets.ts";
import { settingsRoutes } from "./routes/settings.ts";
import { teamRoutes } from "./routes/team.ts";
import { templateRoutes } from "./routes/templates.ts";
import { webhookRoutes } from "./routes/webhooks.ts";
import { workflowRoutes } from "./routes/workflows.ts";
import type { Deps } from "./services/conversation.ts";

const WEB = path.resolve(import.meta.dirname, "../../frontend/dist");

export function createApp({ env, deps }: { env: Env; deps: Deps }) {
  const app = express();
  // One proxy in front (Render), so that the visitor's own address is used for the login limit.
  app.set("trust proxy", 1);
  // The web app opens large Excel files in a worker that it makes itself.
  app.use(helmet({ contentSecurityPolicy: { directives: { "worker-src": ["'self'", "blob:"] } } }));

  app.get("/health", (_req, res) => { res.sendStatus(mongoose.connection.readyState === 1 ? 200 : 503); });
  app.use("/webhooks/n8n", express.json({ limit: "1mb" }), n8nCalls(deps));
  app.use("/webhooks", webhookRoutes(env, deps));

  app.use(compression());
  app.use("/api", express.json({ limit: "2mb" }), authRoutes(env)); // everything after this needs a login
  app.use("/api/bots", botRoutes);
  app.use("/api/workflows", workflowRoutes(deps));
  app.use("/api/sets", setRoutes);
  app.use("/api/chats", chatRoutes(deps));
  app.use("/api/replies", savedReplyRoutes);
  app.use("/api/files", messageFileRoutes(deps));
  app.use("/api/uploads", uploadRoutes);
  app.use("/api/contacts", contactRoutes);
  app.use("/api/complaints", complaintRoutes);
  app.use("/api/templates", templateRoutes(deps));
  app.use("/api/campaigns", campaignRoutes(deps));
  app.use("/api/marketing", marketingRoutes(deps));
  app.use("/api/connections", connectionRoutes(env, deps));
  app.use("/api/n8n", n8nRoutes(deps));
  app.use("/api/costs", costRoutes);
  app.use("/api/activity", activityRoutes);
  app.use("/api/home", homeRoutes(deps));
  app.use("/api/team", teamRoutes);
  app.use("/api/settings", settingsRoutes(env, deps));
  app.use("/api", () => { throw new HttpError(404, "Not found."); });

  if (existsSync(WEB)) {
    app.use(express.static(WEB, { index: false, setHeaders: (res, file) => { if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader("cache-control", "public, max-age=31536000, immutable"); } }));
    app.get("/{*page}", (_req, res) => { res.setHeader("cache-control", "no-cache"); res.sendFile(path.join(WEB, "index.html")); });
  }
  app.use(errorHandler);
  return app;
}
