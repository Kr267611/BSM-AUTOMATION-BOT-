import bcrypt from "bcryptjs";
import { Router } from "express";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import type { Me, Person } from "../../../shared/api.ts";
import type { Env } from "../env.ts";
import { clearLogin, HttpError, me, read, requireLogin, setLogin } from "../http.ts";
import { User, type UserDoc } from "../models.ts";
import { accessOf } from "../services/access.ts";

export const Password = z.string().min(10, "use at least 10 characters").max(72, "use up to 72 characters");
export const personOf = (u: UserDoc): Person => ({ id: String(u._id), name: u.name, email: u.email, phone: u.phone ?? null, role: u.role, active: u.active });

/** Compared with when the email is unknown, so that both cases take the same time. */
const NOBODY = bcrypt.hashSync("nobody", 10);

export function authRoutes(env: Env) {
  const router = Router();
  const secure = env.NODE_ENV === "production";
  const limit = rateLimit({ windowMs: 15 * 60_000, limit: 20, skipSuccessfulRequests: true, message: { error: "Too many wrong tries. Wait 15 minutes." } });

  router.post("/login", limit, async (req, res) => {
    const { email, password } = read(z.object({ email: z.string(), password: z.string() }), req.body);
    const user = await User.findOne({ email: email.trim().toLowerCase(), active: true }).select("+passwordHash");
    const right = await bcrypt.compare(password, user?.passwordHash ?? NOBODY);
    if (!user || !right) throw new HttpError(401, "The email or password is wrong.");
    setLogin(res, user, env.JWT_SECRET, secure);
    res.json({ ...personOf(user), access: await accessOf(user.role) } satisfies Me);
  });

  router.post("/logout", (_req, res) => {
    clearLogin(res);
    res.json({});
  });

  router.use(requireLogin(env.JWT_SECRET));
  router.get("/me", (_req, res) => { res.json({ ...personOf(me(res)), access: res.locals.access } satisfies Me); });

  router.put("/me/password", limit, async (req, res) => {
    const { current, next } = read(z.object({ current: z.string(), next: Password }), req.body);
    const user = (await User.findById(me(res)._id).select("+passwordHash"))!;
    if (!(await bcrypt.compare(current, user.passwordHash))) throw new HttpError(400, "The current password is wrong.");
    user.passwordHash = await bcrypt.hash(next, 10);
    user.loginVersion += 1;
    await user.save();
    setLogin(res, user, env.JWT_SECRET, secure);
    res.json({});
  });
  return router;
}
