import { AREAS, DEFAULT_ACCESS, FULL, type Access, type Area } from "../../../shared/access.ts";
import { RoleAccess, type Role } from "../models.ts";

export async function accessOf(role: Role): Promise<Access> {
  if (role === "Admin") return FULL;
  const saved = await RoleAccess.findById(role).lean();
  return { ...DEFAULT_ACCESS[role], ...known(saved?.access) };
}

/** Leaves out areas that a newer version of the app has dropped or changed. */
function known(access: Partial<Access> = {}): Partial<Access> {
  return Object.fromEntries(Object.entries(access).filter(([area, level]) => AREAS[area as Area]?.levels.includes(level)));
}
