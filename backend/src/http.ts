import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { z } from "zod";
import { may, type Access, type Area } from "../../shared/access.ts";
import type { ApiError } from "../../shared/api.ts";
import { User, type UserDoc } from "./models.ts";
import { accessOf } from "./services/access.ts";

/** An error whose text is written for the person using the app. */
export class HttpError extends Error {
  status: number;
  extra: Partial<ApiError>;
  constructor(status: number, message: string, extra: Partial<ApiError> = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

const COOKIE = "bsm_login";
const WEEK = 7 * 24 * 3600;

export function setLogin(res: Response, user: UserDoc, secret: string, secure: boolean) {
  const token = jwt.sign({ sub: String(user._id), v: user.loginVersion }, secret, { expiresIn: WEEK });
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: "lax", secure, maxAge: WEEK * 1000, path: "/" });
}

export function clearLogin(res: Response) {
  res.clearCookie(COOKIE, { path: "/" });
}

export function requireLogin(secret: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    let claims: jwt.JwtPayload | null = null;
    try { claims = token ? (jwt.verify(token, secret, { algorithms: ["HS256"] }) as jwt.JwtPayload) : null; } catch { /* expired or forged */ }
    // Read each time, so that switching a person off or changing their role works at once.
    const user = claims?.sub ? await User.findById(claims.sub) : null;
    if (!user || !user.active || user.loginVersion !== claims!.v) throw new HttpError(401, "Please log in.");
    res.locals.user = user;
    res.locals.access = await accessOf(user.role);
    next();
  };
}

export const me = (res: Response) => res.locals.user as UserDoc;

export const mayHere = (res: Response, area: Area, level: "see" | "change" = "see") => may(res.locals.access as Access, area, level);
export const seesAll = (res: Response) => mayHere(res, "everyone");

function refuseUnless(allowed: boolean) {
  if (!allowed) throw new HttpError(403, "Your role does not allow this.");
}

/** Looking needs "see", and everything else needs "change". Give `level` to ask for the same each time. */
export function requireAccess(area: Area, level?: "see" | "change") {
  return (req: Request, res: Response, next: NextFunction) => {
    refuseUnless(mayHere(res, area, level ?? (req.method === "GET" ? "see" : "change")));
    next();
  };
}

export function requireAdmin(_req: Request, res: Response, next: NextFunction) {
  refuseUnless(me(res).role === "Admin");
  next();
}

export function read<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new HttpError(400, `${issue.path.join(".") || "Request"}: ${issue.message}`);
}

/** Compares a secret without telling by the time it takes how much of it was right. */
export function sameText(given: unknown, secret: string): boolean {
  if (!secret || typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(secret)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A document ID from the address. Anything that is not one gives 404. */
export function idOf(req: Request, name = "id"): string {
  const id = String(req.params[name]);
  if (!mongoose.isObjectIdOrHexString(id)) throw new HttpError(404, "Not found.");
  return id;
}

export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction) {
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, ...error.extra } satisfies ApiError);
    return;
  }
  // Express's own errors, such as a body that is not JSON.
  const status = (error as { status?: number }).status;
  if (status && status < 500) {
    res.status(status).json({ error: "The request could not be read." } satisfies ApiError);
    return;
  }
  console.error(`${req.method} ${req.path}`, error);
  res.status(500).json({ error: "Something went wrong on the server. Try again." } satisfies ApiError);
}
