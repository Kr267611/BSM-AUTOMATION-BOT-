# BSM Automation Bot

In-house WhatsApp platform for Bhaskar Silk Mills. Bots are drawn on a canvas, tried on a test phone, and then answer
parties on WhatsApp.

**Works now (Part 1)**

- Bot canvas: messages, questions with buttons or lists, conditions, saved values, numbers such as `C-0001`, Google Sheet
  rows, team alerts, jumps and handing the chat to a person
- Test phone that runs the drawing before it is saved; nothing is sent
- "Rediscover replies", a ready bot for the five template buttons. It is off until its `[[blanks]]` are filled in
- Chats, contacts, opt-out, team logins with roles, and a page that shows what is connected

**Comes later:** contact import, segments and complaint records (Part 2), templates, campaigns and automations (Part 3),
replying from Live Chat (Part 4). See the [design](docs/superpowers/specs/2026-12-25-whatsapp-platform-design.md).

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
needed at first; the rest can stay empty until WhatsApp and Google are connected. Any host that runs Node works too:

```bash
npm ci --include=dev && npm run build && npm start
```

Run **one** copy of the server. It keeps the messages of each chat in order, which two copies cannot do together.

After the first login, open **Connections**. It shows the addresses to enter in the Meta app or in com.bot, and the email to
share Google Sheets with.

## Keep in mind

- Only one system may answer a number. Before switching a bot on here, switch off the same bot in com.bot or elsewhere, or
  parties get two replies.
- WhatsApp allows free text only within 24 hours of the party's last message. Bots answer inside that time by nature.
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
