# Part 1: bot canvas, engine and webhook. Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Staff can draw a bot, try it on a test phone, switch it on, and have it answer real WhatsApp messages and button taps, with every tap logged and written to a Google Sheet.

**Architecture:** `shared/flow.ts` holds the bot's shape and its checks and is used by both sides. The engine (`backend/src/engine`) is plain functions that act only through a `Ports` object; live chats and the test phone pass different ports. Express stores each webhook call, processes it per contact in order, and serves the built React app.

**Tech Stack:** Node 22.18+ (runs TypeScript directly), Express 5, Mongoose 9, zod, React 19, Vite 8, @xyflow/react, google-auth-library, node:test with mongodb-memory-server-core.

**Spec:** `docs/superpowers/specs/2026-12-25-whatsapp-platform-design.md`

## Global Constraints

- Public repo: no phone numbers, party data, sheet links, staff names or keys, in code, tests or docs. Tests use made-up numbers such as `919800000001`.
- UI text, code, comments and docs in plain English.
- TypeScript must be erasable (no enums, no parameter properties), imports end in `.ts`.
- Roles: `Admin`, `MIS`, `Sales`, `CRM`. Bots: Admin and MIS. Team: Admin.
- WhatsApp limits: text 4096; text with options 1024; up to 3 options are buttons (20 characters each), 4 to 10 are a list (24 characters each).
- Free text only within 24 hours of the party's last message.
- Day boundaries and `{{date}}`/`{{time}}` use `Asia/Kolkata`.
- Sheet values are written with `valueInputOption=RAW`.

## Review Focus

1. The same webhook delivered twice, or two taps in the same second: one reply per message, in order (Task 4).
2. A party whose phone number WhatsApp leaves out: contact is still created and answered (Task 3, Task 4).
3. A tap on an old question's button while another question is waiting: treated as "not an answer", never as the wrong option (Task 2).
4. "hi" as a "contains" word must not match "this"; Hindi words must match whole (Task 2).
5. Two people editing one bot: the second save is refused, not silently overwriting (Task 5).

## Files

| Path | Responsibility |
|-|-|
| `shared/flow.ts` | Box types, limits, `validateFlow`, `sheetIdFrom`, `newBoxData` |
| `backend/src/engine/words.ts` | `normalise`, `matchStart` |
| `backend/src/engine/run.ts` | `startFlow`, `resumeFlow`, `isAnswer`, `Ports`, `State` |
| `backend/src/engine/testPhone.ts` | `testStep` |
| `backend/src/models.ts` | Mongoose models |
| `backend/src/whatsapp/inbound.ts` | `parseWebhook`, `verifySignature` |
| `backend/src/whatsapp/sender.ts` | `Sender`, `metaSender`, `noSender` |
| `backend/src/services/*.ts` | `contacts`, `conversation`, `outbox` (sending), `sheets`, `webhooks`, `jobs`, `bots` |
| `backend/src/routes/*.ts` | HTTP API |
| `frontend/src/pages/*.tsx`, `frontend/src/builder/*.tsx` | Screens and the canvas |

---

### Task 1: Project setup and the bot's shape

**Files:** Create `package.json`, `backend/package.json`, `backend/tsconfig.json`, `shared/flow.ts`; Test `backend/test/flow.test.ts`

**Interfaces, produces:**
```ts
type BoxType = 'start'|'message'|'question'|'save'|'check'|'counter'|'sheet'|'goto'|'alert'|'handover'
type Box = { id: string; type: BoxType; position: {x:number;y:number}; data: BoxData[type] }
type Line = { id: string; source: string; sourceHandle: string; target: string }
type Flow = { boxes: Box[]; lines: Line[] }
type Problem = { boxId?: string; level: 'error'|'warning'; text: string }
validateFlow(flow: Flow): Problem[]
sheetIdFrom(link: string): string | null
outputsOf(box: Box): { id: string; label: string }[]
```
Output handle ids: start `row:<id>` (or `next` for first-of-day), question `opt:<id>` or `next`, plus `noMatch` and `noInput`; check `rule:<id>` and `else`; goto and handover none; others `next`.

- [ ] Write failing tests: start without words, start row without a line, empty text, `[[` left in text, 21-character button, 11 options, duplicate labels, goto to a missing box, loop without a question, and a sheet box without a sheet are `error`; an unconnected box and an unknown `{{word}}` are `warning`; a small complete flow gives `[]`.
- [ ] Run `npm test -w backend`; fails on the missing module.
- [ ] Implement `shared/flow.ts`.
- [ ] Run again; passes. Commit.

### Task 2: Engine and test phone

**Files:** Create `backend/src/engine/{words,run,testPhone}.ts`; Test `backend/test/{words,run,testPhone}.test.ts`

**Interfaces, produces:**
```ts
normalise(text: string): string
matchStart(flow, text, ctx: {firstOfDay: boolean}): { output: string; strength: 'exact'|'contains'|'firstOfDay' } | null
type Input = { kind:'text'|'button'|'media'; text: string; replyId?: string } | { kind:'noInput' }
type State = { boxId: string; tries: number; vars: Record<string,string>; waitMinutes: number|null }
type Out = { text: string; options?: {id:string;label:string}[] }
interface Ports { fields(): Record<string,string>; now(): Date; send(o: Out): Promise<void>; saveContact(field,value); nextNumber(name): Promise<number>; addSheetRow(r:{spreadsheetId,tab,cells:{header,value}[]}); alert(a:{userIds:string[];text:string}); handover(userId: string|null) }
startFlow(flow, output: string, text: string, ports): Promise<State|null>
resumeFlow(flow, state, input, ports): Promise<State|null>
isAnswer(flow, state, input): boolean
testStep(body: {flow, state, input, contact}): Promise<{state, contact, events}>
```

- [ ] Failing tests for words: `"Visit our mill!"` equals `"visit our mill"`; contains `hi` does not match `this is` but matches `Hi sir`; `नमस्ते` matches `नमस्ते जी`; an emoji-only word matches itself.
- [ ] Failing tests for the engine: each of five start rows sends its own reply; question by button id, by typed label, by typed number; wrong answer repeats the options twice, then takes `noMatch`; a button id from another box is not an answer; `noInput` takes its line or ends; check rules equals/contains/between/empty and else; counter pads (`C-0007`) and fills its variable; goto jumps; a loop stops after 50 boxes; handover ends the flow; unknown `{{x}}` becomes empty.
- [ ] Failing test for the test phone: a full run returns the sent messages plus "Would add a row..." notes.
- [ ] Implement, run, pass, commit.

### Task 3: WhatsApp in and out, database

**Files:** Create `backend/src/{env,db,models}.ts`, `backend/src/whatsapp/{inbound,sender}.ts`, `backend/src/services/contacts.ts`; Test `backend/test/{inbound,sender,contacts}.test.ts`

**Interfaces, produces:**
```ts
type Incoming = { type:'message'; id; phone: string|null; waUserId: string|null; name: string|null; at: Date; input: Input } | { type:'status'; id; status:'sent'|'delivered'|'read'|'failed'; error: string|null }
parseWebhook(raw: unknown, phoneNumberId?: string): { understood: boolean; events: Incoming[] }
verifySignature(secret: string, body: Buffer, header: string|undefined): boolean
interface Sender { ready: boolean; send(to:{phone,waUserId}, o: Out): Promise<{ id: string }> }
findOrCreateContact(e: {phone, waUserId, name}): Promise<ContactDoc>
```

- [ ] Failing tests: text, template button (`type: "button"`), `button_reply`, `list_reply`, image, statuses; a message without `from` but with `from_user_id`; Meta's shape nested under one wrapper key; an unknown shape gives `understood: false`; another phone number's events are skipped; signature right, wrong, missing.
- [ ] Failing tests for the sender (fetch stubbed): 3 options become `interactive.button`, 4 become `interactive.list`; `to` for a phone, `recipient` for a user ID; Meta's error text is surfaced.
- [ ] Failing tests for contacts: same person by phone then by user ID is one contact; two user-ID-only contacts can coexist.
- [ ] Implement, run, pass, commit.

### Task 4: Live conversations, sheets and background jobs

**Files:** Create `backend/src/services/{conversation,outbox,sheets,webhooks,jobs}.ts`; Test `backend/test/{conversation,sheets,webhooks}.test.ts`

**Interfaces, produces:**
```ts
handleMessage(e: Incoming & {type:'message'}, deps: Deps): Promise<void>
handleStatus(e): Promise<void>
processWebhookLog(id: string, deps): Promise<void>
runNoInput(deps, now?: Date): Promise<void>
runSheetRows(client: SheetsClient, now?: Date): Promise<void>
interface SheetsClient { headers(id, tab): Promise<string[]>; append(id, tab, row: string[]): Promise<void> }
```

- [ ] Failing tests: tap gets its reply and one waiting sheet row; same message ID twice gives one reply; two quick messages are answered in order; a delivery older than 24 hours is logged with no reply; STOP opts out; Engagement = Stop opts out; mid-question tap on another bot's button switches bots; after a hand-over only exact words reply, until marked done; no sender set up marks the reply failed with the reason; `read` is never overwritten by a late `delivered`.
- [ ] Failing tests for sheets: values land under matching headers whatever their order; missing header keeps the row waiting with a plain reason; a failed call is retried later, given up after 8 tries, and can be retried by hand.
- [ ] Failing test for webhooks: an unprocessed stored call is picked up again.
- [ ] Implement, run, pass, commit.

### Task 5: HTTP API

**Files:** Create `backend/src/{app,server,seed}.ts`, `backend/src/middleware.ts`, `backend/src/services/bots.ts`, `backend/src/routes/{auth,team,bots,chats,home,settings,webhooks}.ts`; Test `backend/test/api.test.ts`

**Interfaces, produces (JSON, cookie login):** `POST /api/login`, `POST /api/logout`, `GET /api/me`, `PUT /api/me/password`; `GET|POST /api/bots`, `GET|PUT|DELETE /api/bots/:id`, `POST /api/bots/:id/{copy,active}`, `POST /api/bots/test`; `GET /api/chats`, `GET /api/chats/:id`, `POST /api/chats/:id/done`; `GET /api/contacts`; `GET /api/home`; `GET|POST /api/team`, `PATCH /api/team/:id`; `GET /api/settings`, `GET /api/settings/webhooks`, `POST /api/settings/sheets/{check,retry}`; `GET|POST /webhooks/meta`, `POST /webhooks/combot/:secret`; `GET /health`.

- [ ] Failing tests: no cookie is 401; Sales cannot save a bot (403) and sees only assigned chats; switching on a bot with errors is 422 with the problems; same exact words as another live bot is 409; saving with an old `version` is 409; Meta challenge echoes only with the right token; bad signature is 401; wrong com.bot secret is 404; a switched-off user is logged out; the last Admin cannot be removed.
- [ ] Seed: first Admin from `ADMIN_EMAIL`/`ADMIN_PASSWORD`; a switched-off "Rediscover replies" bot with the five buttons and `[[...]]` blanks.
- [ ] Implement, run, pass, commit.

### Task 6: Web app shell and lists

**Files:** Create `frontend/` (Vite), `src/{main,App,api,ui}.tsx`, `src/pages/{Login,Home,Bots,Chats,Contacts,Team,Settings}.tsx`, `src/styles.css`

- [ ] Sidebar layout like com.bot's (navy on light grey), collapsing on phones; menu items limited to what the role may open; only screens that work.
- [ ] Each list has loading, empty and error states. Commit after `npm run typecheck` and `npm run build` pass.

### Task 7: Canvas

**Files:** Create `frontend/src/builder/{Builder,BoxCard,BoxForm,AddMenu,TestPhone,boxInfo}.tsx`

- [ ] Add boxes from a menu or by dropping a line on empty canvas; edit in a side panel; copy and delete; one line per output; live problem list from `validateFlow` that jumps to the box; on/off; save with unsaved-changes warning.
- [ ] Test phone runs the drawing as it is on screen, saved or not, with tappable options and a "party does not answer" button.
- [ ] Typecheck, build, commit.

### Task 8: Prove it end to end

- [ ] Start the real server with MongoDB; in a browser: log in, fill the blanks of the Rediscover bot, run all five buttons on the test phone, switch it on.
- [ ] Post signed Meta-format taps to `/webhooks/meta` with a stand-in for Meta's API and Google; check the five replies, the sheet rows and the opt-out.
- [ ] `render.yaml`, `.env.example`, README with setup steps. Commit and push.
