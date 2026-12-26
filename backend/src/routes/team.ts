import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import { AREAS, type Access, type Area, type Level } from "../../../shared/access.ts";
import type { PersonName } from "../../../shared/api.ts";
import { phoneFrom } from "../../../shared/contacts.ts";
import { HttpError, idOf, me, read, requireAdmin } from "../http.ts";
import { RoleAccess, ROLES, User } from "../models.ts";
import { accessOf } from "../services/access.ts";
import { record } from "../services/activity.ts";
import { isDuplicate } from "../services/contacts.ts";
import { Password, personOf } from "./auth.ts";

/** Empty means no number. */
const Phone = z.string().max(40).nullable().transform((v, ctx) => {
  if (!v?.trim()) return null;
  const phone = phoneFrom(v);
  if (!phone) { ctx.addIssue("write a 10-digit mobile number, or a foreign number with + in front"); return z.NEVER; }
  return phone;
});
const Fields = z.object({ name: z.string().trim().min(1).max(100), phone: Phone, role: z.enum(ROLES) });

export const teamRoutes = Router();

teamRoutes.get("/names", async (_req, res) => {
  const people = await User.find({ active: true }).sort({ name: 1 });
  res.json(people.map((u): PersonName => ({ id: String(u._id), name: u.name, role: u.role })));
});

teamRoutes.use(requireAdmin);

teamRoutes.get("/", async (_req, res) => { res.json((await User.find().sort({ active: -1, name: 1 })).map(personOf)); });

teamRoutes.post("/", async (req, res) => {
  const { password, ...fields } = read(Fields.extend({ email: z.email().max(200), password: Password }), req.body);
  try {
    const user = await User.create({ ...fields, passwordHash: await bcrypt.hash(password, 10) });
    await record(me(res), `Added ${user.name} to the team as ${user.role}`, "/team");
    res.status(201).json(personOf(user));
  } catch (e) {
    throw isDuplicate(e) ? new HttpError(409, "Someone with this email is already in the team.") : e;
  }
});

teamRoutes.patch("/:id", async (req, res) => {
  const id = idOf(req);
  const { password, ...change } = read(Fields.partial().extend({ active: z.boolean().optional(), password: Password.optional() }), req.body);
  const user = await User.findById(id).select("+passwordHash");
  if (!user) throw new HttpError(404, "Not found.");
  const staysAdmin = (change.active ?? user.active) && (change.role ?? user.role) === "Admin";
  if (!staysAdmin && !(await User.exists({ _id: { $ne: id }, role: "Admin", active: true }))) {
    throw new HttpError(409, "This is the only Admin. Make someone else Admin first.");
  }
  user.set(change);
  if (password) {
    user.passwordHash = await bcrypt.hash(password, 10);
    user.loginVersion += 1;
  }
  await user.save();
  await record(me(res), `Changed ${user.name} in the team`, "/team");
  res.json(personOf(user));
});

const roles = ROLES.filter((r) => r !== "Admin");
teamRoutes.get("/roles", async (_req, res) => { res.json(Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await accessOf(r)])))); });

const AccessSchema = z.object(Object.fromEntries((Object.entries(AREAS) as [Area, { levels: Level[] }][]).map(([area, { levels }]) => [area, z.enum(levels as [Level, ...Level[]])])) as unknown as Record<Area, z.ZodType<Level>>);
teamRoutes.put("/roles/:role", async (req, res) => {
  const role = roles.find((r) => r === req.params.role);
  if (!role) throw new HttpError(404, "Not found.");
  const access: Access = read(AccessSchema, req.body);
  await RoleAccess.replaceOne({ _id: role }, { access }, { upsert: true });
  await record(me(res), `Changed what the role ${role} may do`, "/team/roles");
  res.json(access);
});
