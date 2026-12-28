import { Router } from "express";
import { z } from "zod";
import { CONNECTIONS, KEY_PLACES, siteOf, type KeyPlace } from "../../../shared/connection.ts";
import type { Env } from "../env.ts";
import { idOf, me, read, requireAccess } from "../http.ts";
import { record } from "../services/activity.ts";
import { connectionList, findNumbers, removeConnection, saveConnection, startReceiving, testConnection } from "../services/connections.ts";
import type { Deps } from "../services/conversation.ts";
import { hookUrlProblem } from "../services/hooks.ts";

const name = z.string().trim().min(1, "give it a name").max(80);
const number = (what: string) => z.string().trim().regex(/^\d{5,25}$/, `the ${what} has only digits`);
/** Pasted keys often bring a space or a line break along. Neither can be sent. */
const secret = z.string().trim().max(4000).regex(/^[\x21-\x7e]*$/, "it has a space or a letter that keys never have");
const address = z.string().trim().max(1000);

const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("whatsapp"), name, phoneNumberId: number("phone number ID"), businessId: number("WhatsApp account ID"), token: secret, appSecret: secret }),
  z.object({ kind: z.literal("google"), name, json: z.string().trim().max(10_000) }),
  z.object({
    kind: z.literal("key"), name, site: address, place: z.enum(Object.keys(KEY_PLACES) as [KeyPlace, ...KeyPlace[]]), field: z.string().trim().max(100),
    key: z.string().trim().max(4000).regex(/^[\x20-\x7e]*$/, "it has a letter that keys never have"), testUrl: address, anyway: z.boolean().default(false),
  }).transform((b, ctx) => {
    const wrong = (path: string, message: string) => { ctx.addIssue({ code: "custom", path: [path], message }); return z.NEVER; };
    const site = siteOf(b.site);
    const problem = hookUrlProblem(b.site);
    if (problem || !site) return wrong("site", problem ?? "write the address of the program");
    if (b.testUrl && siteOf(b.testUrl) !== site) return wrong("testUrl", `the address to test with must be on ${site}`);
    if (b.place === "header" && !/^[A-Za-z0-9_-]+$/.test(b.field)) return wrong("field", "write the header's name: letters, numbers and -");
    if (b.place !== "bearer" && !b.field) return wrong("field", b.place === "basic" ? "write the user name" : "write the name that the key goes under");
    return { ...b, site };
  }),
]);

export function connectionRoutes(env: Env, deps: Deps) {
  const router = Router();
  router.use(requireAccess("connections"));
  const list = () => connectionList(env, deps);

  router.get("/", async (_req, res) => { res.json(await list()); });

  router.post("/", async (req, res) => {
    const c = await saveConnection(null, read(Body, req.body), env, deps);
    await record(me(res), `Connected ${CONNECTIONS[c.kind].name}: ${c.name}`, "/connections");
    res.status(201).json({ id: String(c._id) });
  });
  router.put("/:id", async (req, res) => {
    const c = await saveConnection(idOf(req), read(Body, req.body), env, deps);
    await record(me(res), `Changed the connection ${c.name}`, "/connections");
    res.json({ id: String(c._id) });
  });
  router.post("/whatsapp/numbers", async (req, res) => {
    res.json(await findNumbers(read(z.object({ id: z.string().regex(/^[0-9a-f]{24}$/).optional(), token: secret, appSecret: secret }), req.body), env, deps));
  });
  router.post("/:id/receive", async (req, res) => {
    const c = await startReceiving(idOf(req), env, deps);
    if (c.details.receives) await record(me(res), `Switched on receiving for ${c.name}`, "/connections");
    res.json(await list());
  });
  router.post("/:id/test", async (req, res) => {
    await testConnection(idOf(req), env, deps);
    res.json(await list());
  });
  router.delete("/:id", async (req, res) => {
    const c = await removeConnection(idOf(req), env, deps);
    await record(me(res), `Deleted the connection ${c.name}`, "/connections");
    res.json(await list());
  });
  return router;
}
