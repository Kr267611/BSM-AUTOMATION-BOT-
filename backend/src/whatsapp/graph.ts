/** Calls to Meta's Graph API. */
export interface GraphConfig { token: string; version: string; baseUrl?: string; fetchFn?: typeof fetch }
export interface MetaConfig extends GraphConfig { phoneNumberId: string }

export class MetaError extends Error {
  /** Meta's own number for the reason. Null when Meta gave none. */
  code: number | null;
  constructor(message: string, code: number | null) { super(message); this.code = code; }
}

type Reply = { error?: { message?: string; code?: number; error_user_msg?: string; error_data?: { details?: string } } };
type Call = { json?: unknown; body?: Uint8Array<ArrayBuffer> | FormData; headers?: Record<string, string>; query?: Record<string, string>; seconds?: number };

/** A new token does not help here, so say what does. */
const BLOCKED = "Meta has stopped your Meta app or account. Look in Business Support Home at Meta for the reason, and ask for a review there.";

export function graph({ token, version, baseUrl = "https://graph.facebook.com", fetchFn = fetch }: GraphConfig) {
  return async function call<T extends object>(method: "GET" | "POST" | "DELETE", path: string, { json, body, headers, query, seconds = 15 }: Call = {}): Promise<T> {
    const res = await fetchFn(`${baseUrl}/${version}/${path}${query ? `?${new URLSearchParams(query)}` : ""}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(json === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: json === undefined ? body : JSON.stringify(json),
      signal: AbortSignal.timeout(seconds * 1000),
    });
    const reply = await res.json().catch(() => null) as (T & Reply) | null;
    if (!res.ok || !reply || reply.error) {
      const e = reply?.error;
      const said = [e?.error_user_msg ?? e?.message ?? `WhatsApp answered ${res.status}`, e?.error_data?.details].filter(Boolean).join(": ");
      throw new MetaError(/api access blocked/i.test(said) ? `${said} ${BLOCKED}` : said, e?.code ?? null);
    }
    return reply;
  };
}

/** Sending again soon can help: too fast, or a short failure at Meta. */
const TRY_AGAIN = new Set([2, 4, 80007, 130429, 131000, 131016, 131056, 131057, 133004]);
/** Nothing more can go out until someone puts something right: the login, the payment, the account or the template. */
const STOP_ALL = new Set([0, 3, 10, 190, 200, 368, 131005, 131031, 131042, 131045, 131048, 132001, 132015, 132016, 133010]);

const NOT_CONNECTED = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"]);

/** What a failed send means for the rest of a campaign. */
export function whatNext(e: unknown): "tryAgain" | "stopAll" | "failed" {
  if (e instanceof MetaError) return e.code === null ? "failed" : TRY_AGAIN.has(e.code) ? "tryAgain" : STOP_ALL.has(e.code) ? "stopAll" : "failed";
  // The message never left. After any other broken call it may have arrived, so sending it again could send it twice.
  const code = (e as { cause?: { code?: string } }).cause?.code;
  return code && NOT_CONNECTED.has(code) ? "tryAgain" : "failed";
}
