/** Google Sheet rows wait in the database and are written from there, so a Google outage never holds up a reply. */
import { JWT } from "google-auth-library";
import { normalise } from "../../../shared/words.ts";
import { SheetRow } from "../models.ts";

export interface SheetsClient {
  /** The first row of the tab. */
  headers(spreadsheetId: string, tab: string): Promise<string[]>;
  append(spreadsheetId: string, tab: string, row: string[]): Promise<void>;
}

const MAX_TRIES = 8;

export async function runSheetRows(client: SheetsClient, now = new Date()) {
  for (;;) {
    // Pushing the next try ahead claims the row. If the server stops here, the row is due again in a few minutes.
    const row = await SheetRow.findOneAndUpdate(
      { status: "waiting", nextTryAt: { $lte: now } },
      [{ $set: { tries: { $add: ["$tries", 1] }, nextTryAt: { $add: [now, { $multiply: [60_000, { $pow: [2, { $add: ["$tries", 1] }] }] }] } } }],
      { sort: { at: 1 }, returnDocument: "after", updatePipeline: true },
    );
    if (!row) return;
    try {
      const headers = (await client.headers(row.spreadsheetId, row.tab)).map(normalise);
      const values = headers.map(() => "");
      for (const cell of row.cells) {
        const at = headers.indexOf(normalise(cell.header));
        if (at < 0) throw new Error(`"${row.tab}" has no column "${cell.header}" in its first row`);
        values[at] = cell.value;
      }
      await client.append(row.spreadsheetId, row.tab, values);
      await SheetRow.updateOne({ _id: row._id }, { status: "done", error: null });
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      await SheetRow.updateOne({ _id: row._id }, { status: row.tries >= MAX_TRIES ? "failed" : "waiting", error });
    }
  }
}

/** Rows that have failed at least once and are not written yet. */
export const STUCK = { status: { $in: ["waiting" as const, "failed" as const] }, error: { $ne: null } };

/** Puts every stuck row back in line at once. */
export async function retryRows() {
  await SheetRow.updateMany(STUCK, { status: "waiting", tries: 0, nextTryAt: new Date() });
}

/** The part of Google's client that is used here. */
type Requester = { request(o: { url: string; method?: "GET" | "POST"; data?: unknown }): Promise<{ data: any }> };

export function googleSheets(auth: Requester): SheetsClient {
  const url = (id: string, range: string) => `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}`;
  const quoted = (tab: string) => `'${tab.replaceAll("'", "''")}'`;
  const call = async (tab: string, o: Parameters<Requester["request"]>[0]) => {
    try { return await auth.request(o); } catch (e) { throw new Error(readable(e, tab)); }
  };
  return {
    async headers(id, tab) {
      const res = await call(tab, { url: url(id, `${quoted(tab)}!1:1`) });
      return (res.data.values?.[0] ?? []).map(String);
    },
    async append(id, tab, row) {
      // RAW keeps a party's "=..." text from running as a formula.
      await call(tab, { url: `${url(id, `${quoted(tab)}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, method: "POST", data: { values: [row] } });
    },
  };
}

function readable(e: unknown, tab: string): string {
  const { response, message } = e as { response?: { status?: number; data?: { error?: { message?: string } } }; message?: string };
  const reason = response?.data?.error?.message ?? message ?? "Google did not answer";
  if (/API has not been used|API .*disabled/.test(reason)) return "Switch on the Google Sheets API in the Google Cloud project of the app's Google email";
  if (response?.status === 403) return "No access. Share the sheet with the app's Google email as Editor";
  if (response?.status === 404) return "The sheet was not found. Check its link";
  if (reason.startsWith("Unable to parse range")) return `The sheet has no tab named "${tab}"`;
  return reason;
}

/** From the service account's JSON key. `email` is the address a sheet must be shared with. */
export function googleAccount(json: string): { email: string; client: SheetsClient } {
  let key: { client_email?: string; private_key?: string };
  try { key = JSON.parse(json); } catch { throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON"); }
  if (!key.client_email || !key.private_key) throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON has no client_email or private_key");
  const auth = new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets"] });
  return { email: key.client_email, client: googleSheets(auth) };
}
