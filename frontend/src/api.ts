import type { ApiError } from "../../shared/api.ts";
import type { Problem } from "../../shared/flow.ts";

export class ApiFailure extends Error {
  status: number;
  problems: Problem[];
  constructor(status: number, body: Partial<ApiError>) {
    super(body.error ?? "The server did not answer. Check your internet connection and try again.");
    this.status = status;
    this.problems = body.problems ?? [];
  }
}

/** Called when the login has ended, so that the app can show the login page. */
let onLoggedOut = () => {};
export const whenLoggedOut = (f: () => void) => { onLoggedOut = f; };

export async function api<T>(method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(0, {});
  }
  const data = res.status === 204 ? null : await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && path !== "/login") onLoggedOut();
    throw new ApiFailure(res.status, data);
  }
  return data as T;
}
