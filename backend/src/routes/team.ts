import bcrypt from "bcryptjs";
import { Router } from "express";
import { z } from "zod";
import type { PersonName } from "../../../shared/api.ts";
import { HttpError, idOf, read, requireRole } from "../http.ts";
import { ROLES, User } from "../models.ts";
import { isDuplicate } from "../services/contacts.ts";
import { Password, personOf } from "./auth.ts";

/** Digits with country code. Ten digits are an Indian mobile number. */
const Phone = z.string().nullable().transform((v, ctx) => {
  const digits = (v ?? "").replace(/\D/g, "").replace(/^0+/, "");
  if (!digits) return null;
  if (digits.length === 10) return `91${digits}`;
  if (digits.length < 11 || digits.length > 15) { ctx.addIssue("write a full mobile number"); return z.NEVER; }
  return digits;
});
const Fields = z.object({ name: z.string().trim().min(1).max(100), phone: Phone, role: z.enum(ROLES) });

export const teamRoutes = Router();

teamRoutes.get("/names", requireRole("Admin", "MIS"), async (_req, res) => {
  const people = await User.find({ active: true }).sort({ name: 1 });
  res.json(people.map((u): PersonName => ({ id: String(u._id), name: u.name, role: u.role })));
});

teamRoutes.use(requireRole("Admin"));

teamRoutes.get("/", async (_req, res) => { res.json((await User.find().sort({ active: -1, name: 1 })).map(personOf)); });

teamRoutes.post("/", async (req, res) => {
  const { password, ...fields } = read(Fields.extend({ email: z.email().max(200), password: Password }), req.body);
  try {
    res.status(201).json(personOf(await User.create({ ...fields, passwordHash: await bcrypt.hash(password, 10) })));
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
  res.json(personOf(await user.save()));
});
