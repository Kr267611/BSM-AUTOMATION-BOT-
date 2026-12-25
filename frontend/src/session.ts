import { createContext, use } from "react";
import type { Person } from "../../shared/api.ts";

export const Session = createContext<{ me: Person; logOut: () => void } | null>(null);

export function useSession() {
  const session = use(Session);
  if (!session) throw new Error("Used outside the login");
  return session;
}
export const useMe = (): Person => useSession().me;

/** Admin and MIS build bots and see every chat. */
export const canBuild = (me: Person) => me.role === "Admin" || me.role === "MIS";
