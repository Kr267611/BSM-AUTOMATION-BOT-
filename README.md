# BSM Automation Bot

In-house WhatsApp platform for Bhaskar Silk Mills. Bots are drawn on a canvas, tried on a test phone, and then answer
parties on WhatsApp.

**What it does**

The menu has seven parts, and each page shows its path at the top.

- **Dashboard**: messages of today, new contacts by day, what campaigns reached, what parties tapped, and what waits for you
- **Marketing**: a series of messages to old parties, all on one page
  - One Excel file brings the parties and the messages. Known numbers are updated, never doubled
  - Each party has a permission, a group and a status. Only parties with permission get messages, one a week at most, in the order
    of their group
  - One switch. Messages go out on the days and at the time you choose, up to a number of parties a day, or at once with *Send now*
  - Whoever answers is marked Hot, gets no more of the series, and shows up in the list with the answer and a link to the chat. STOP
    ends all offers
  - WhatsApp is connected, and the messages are sent to Meta for approval, from the same page
- **Channels**
  - *WhatsApp number*: its state and quality, how to connect it, and the latest calls
  - *Templates*: write them, send them to Meta for approval, and bring in the ones Meta already has
  - *Billing*: what messages cost, by kind and by campaign
- **CRM**
  - *Live chat*: reply with text, files, saved replies or templates, give a chat to a person, and see until when free text is allowed
  - *Contacts*, *Custom fields*, *Segments*: import from Excel or CSV, your own fields, tags, groups that keep themselves up to date, and opt-out
  - *Bulk campaigns*: one template to a segment, now or later, with what it will cost, a report, a follow-up, and Excel
  - *Complaints*: a number, a photo, a status, a person and notes, from the bot or by hand
  - *Triggers*: calls to your own programs when something happens
- **Chatbots**: a canvas with messages, questions, conditions, saved values, Google Sheet rows, team alerts, complaints, jumps and
  handing the chat to a person. A test phone runs the drawing before it is saved; nothing is sent. Three bots come ready:
  "Rediscover replies" (off until its `[[blanks]]` are filled in), a welcome desk that answers "Hi" with a menu, and a complaint desk. *Analytics* shows what each bot did
- **Automations**: workflows on the same kind of canvas, which run by themselves
  - They start when another program or a Google Sheet sends data to their address, at set times such as every day at 10:00, or
    when something happens here, such as a closed complaint
  - They check values, work out dates, send approved templates, add sheet rows and alert the team
  - They run once for each party of a segment, up to a number you choose, and leave a party alone for some days after that. This is
    how a series of messages runs: each party gets the next one every week, until they answer or ask for no offers
  - They read a Google Sheet and run once for each row that fits, wait for some days or until a date, and call other programs
  - *Add from a file* brings a ready set: fields, segments, templates, bots and workflows that belong together. In the file they
    know each other by name; [the test](backend/test/sets.test.ts) shows its form. What is there under the same name stays as it
    is, and nothing is switched on
  - *Connections*: accounts in other programs, added once and then chosen in a box. WhatsApp, Google Sheets, and any program that
    takes a key. Each is tested when it is added, and its key is locked away: nobody can read it in the app again
  - *n8n* (a link at the end of *Connections*): for a campaign that is planned in [n8n](https://n8n.io). n8n decides who gets which message; this app sends it, shows it
    in Live chat, and passes the answer back. The page also draws the workflows of n8n, from a file or live with an API key.
    They are changed in n8n only
  - A test run shows what each box would do; nothing is sent. *Run history* keeps every run for 90 days after it ends, and can go on with a
    failed one where it stopped. *Analytics* counts runs and the messages that were delivered and read
- **Workspace**: the team, what each role may see or change, Google Sheets, and who did what

**Not built:** payments, ads and mini-apps. See the
[first design](docs/superpowers/specs/2026-12-25-whatsapp-platform-design.md) for the reasons behind the bot part.

## Run it on a computer

You need Node 22.18 or newer and a MongoDB database.

```bash
npm ci
cp backend/.env.example backend/.env
```

Fill in `backend/.env`, then start the server and the web app in two terminals:

```bash
npm run dev:api
```

```bash
npm run dev:web
```

Open http://localhost:5173 and log in with `ADMIN_EMAIL` and `ADMIN_PASSWORD`.

## Put it online

`render.yaml` describes the service for [Render](https://render.com): New, then Blueprint, then this repository. Render asks
for the values; `backend/.env.example` explains each. Only `MONGO_URI`, `ADMIN_EMAIL` and `ADMIN_PASSWORD` are
needed; WhatsApp and Google are connected in the app. Any host that runs Node works too, with a `CONNECTIONS_KEY` of at
least 24 random characters:

```bash
npm ci --include=dev && npm run build && npm start
```

Run **one** copy of the server. It keeps the messages of each chat in order, which two copies cannot do together.

After the first login, open **Automations**, then **Connections**, and add WhatsApp and Google Sheets. WhatsApp takes two keys
from a Meta app of your own: an access token and the app secret. The app then finds the number, gives Meta its address
(`META_VERIFY_TOKEN` must be set) and subscribes to the messages. It asks first when another app gets the messages of that
account, and never changes a Meta app that already sends its messages elsewhere. **Channels**, then **WhatsApp number** has the
steps to do the same by hand. **Workspace**, then **Google Sheets** shows the email to share sheets with.

## Keep in mind

- Only one system may answer a number. Before switching a bot on here, switch off the same bot in com.bot or elsewhere, or
  parties get two replies.
- WhatsApp allows free text only within 24 hours of the party's last message. Bots answer inside that time by nature.
- One campaign, one sender. If *Marketing* or n8n runs a campaign, keep the workflows here that do the same switched off, or parties get
  everything twice.
- Whoever has the address of a workflow can start it. If it gets into the wrong hands, make a new one in its Start box.
- `CONNECTIONS_KEY` locks the keys under Connections. If it changes or gets lost, they have to be entered again. The key of a
  program goes to that program's site only.
- Workflows that start at set times or wait need a server that runs at that time. A start that is more than 2 hours late is left
  out, and Run history says so.
- A free server that sleeps can miss what others send to it. Use one that is always on before real parties depend on it.
- Sending through com.bot is not built. Messages from com.bot can come in; replies go out through Meta.

## Check a change

```bash
npm run typecheck && npm test
```

The tests download their own MongoDB the first time.

| Folder | What is in it |
| --- | --- |
| `shared/` | The shape of a bot and the checks for it, used by both sides |
| `backend/src/engine/` | Runs a bot. It knows nothing about WhatsApp or the database |
| `backend/src/whatsapp/` | Reads what WhatsApp sends and sends replies |
| `backend/src/services/` | Conversations, contacts, sheets, incoming calls |
| `frontend/src/builder/` | The canvas and the test phone |
