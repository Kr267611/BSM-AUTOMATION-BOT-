import assert from "node:assert/strict";
import { test } from "node:test";
import { SheetRow } from "../src/models.ts";
import { googleSheets, retryRows, runSheetRows, type SheetsClient } from "../src/services/sheets.ts";
import { useDatabase } from "./db.ts";

useDatabase();

const row = (cells: Record<string, string>, extra = {}) =>
  SheetRow.create({ spreadsheetId: "sheet1", tab: "Taps", cells: Object.entries(cells).map(([header, value]) => ({ header, value })), ...extra });

function fake(headers: string[]) {
  const appended: string[][] = [];
  const client: SheetsClient = { headers: async () => headers, append: async (_id, _tab, r) => { appended.push(r); }, rows: async () => [headers] };
  return { client, appended };
}

test("values land under their headings, whatever the order or case", async () => {
  const { client, appended } = fake(["Date", "Phone ", "Remarks", "BUTTON"]);
  await row({ Button: "Call owner", phone: "919800000001" });
  await runSheetRows(client);
  assert.deepEqual(appended, [["", "919800000001", "", "Call owner"]]);
  assert.equal((await SheetRow.findOne())!.status, "done");
  await runSheetRows(client);
  assert.equal(appended.length, 1);
});

test("two runs at once write a row once", async () => {
  const { client, appended } = fake(["A"]);
  await row({ A: "1" });
  await Promise.all([runSheetRows(client), runSheetRows(client)]);
  assert.equal(appended.length, 1);
});

test("a heading that is not in the sheet keeps the row, with a plain reason", async () => {
  const { client, appended } = fake(["Phone"]);
  await row({ Phone: "1", Button: "x" });
  await runSheetRows(client);
  const r = (await SheetRow.findOne())!;
  assert.equal(appended.length, 0);
  assert.equal(r.status, "waiting");
  assert.match(r.error!, /"Taps" has no column "Button"/);
  assert.ok(r.nextTryAt! > new Date());
});

test("a failure is retried later, given up after 8 tries, and can be retried by hand", async () => {
  let down = true;
  const { client, appended } = fake(["A"]);
  const flaky: SheetsClient = { ...client, append: async (...a) => { if (down) throw new Error("Google is down"); return client.append(...a); } };
  await row({ A: "1" });
  let now = Date.now() + 1000;
  await runSheetRows(flaky, new Date(now));
  await runSheetRows(flaky, new Date(now)); // not due yet
  assert.equal((await SheetRow.findOne())!.tries, 1);
  for (let i = 0; i < 10; i++) await runSheetRows(flaky, new Date(now += 24 * 3600_000));
  const failed = (await SheetRow.findOne())!;
  assert.deepEqual([failed.status, failed.tries, failed.error], ["failed", 8, "Google is down"]);
  down = false;
  await retryRows();
  await runSheetRows(flaky);
  assert.deepEqual(appended, [["1"]]);
  assert.equal((await SheetRow.findOne())!.error, null);
});

test("one bad row does not hold up the next", async () => {
  const { client, appended } = fake(["A"]);
  await row({ Nope: "1" });
  await row({ A: "2" });
  await runSheetRows(client);
  assert.deepEqual(appended, [["2"]]);
});

test("Google calls: plain text, quoted tab name, readable errors", async () => {
  const calls: any[] = [];
  let answer: unknown = { data: { values: [["A", "B"]] } };
  const client = googleSheets({ request: async (o: any) => { calls.push(o); if (answer instanceof Error) throw answer; return answer as any; } });
  assert.deepEqual(await client.headers("ID", "Party's taps"), ["A", "B"]);
  assert.equal(calls[0].url, "https://sheets.googleapis.com/v4/spreadsheets/ID/values/" + encodeURIComponent("'Party''s taps'!1:1"));
  await client.append("ID", "Taps", ["=1+1"]);
  assert.match(calls[1].url, /:append\?valueInputOption=RAW&insertDataOption=INSERT_ROWS$/);
  assert.deepEqual(calls[1].data, { values: [["=1+1"]] });
  answer = { data: { values: [["A"], [], [5]] } };
  assert.deepEqual(await client.rows("ID", "Taps"), [["A"], [], ["5"]]);
  answer = { data: { values: Array.from({ length: 10_002 }, () => ["x"]) } };
  await assert.rejects(client.rows("ID", "Taps"), /more than 10000 rows/);
  const error = (status: number, message: string) => Object.assign(new Error("x"), { response: { status, data: { error: { message } } } });
  answer = error(403, "The caller does not have permission");
  await assert.rejects(client.headers("ID", "Taps"), /Share the sheet/);
  answer = error(403, "Google Sheets API has not been used in project 123 before or it is disabled. Enable it by visiting ...");
  await assert.rejects(client.headers("ID", "Taps"), /Switch on the Google Sheets API/);
  answer = error(404, "Requested entity was not found.");
  await assert.rejects(client.headers("ID", "Taps"), /not found/);
  answer = error(400, "Unable to parse range: 'Taps'!1:1");
  await assert.rejects(client.headers("ID", "Taps"), /no tab named "Taps"/);
});
