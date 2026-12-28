# Connections

**Why.** Keys were in three places: WhatsApp's and Google's in the server's settings, and those of other programs inside each
box. Changing one meant a restart, or going through every workflow. n8n has a better way: add an account once, then choose it.

**What people get.** *Automations*, then *Connections*: a list of accounts with their state and where they are used. *Add
connection* asks for the kind and its keys, tests them, and saves them. The box "Call another program" has a list to choose from.

## Approaches

1. **Our own Connections page** (chosen). One place, one app, and WhatsApp can be set up without touching the server.
2. n8n beside this app. Two programs and two servers to look after, and WhatsApp's keys would still be here.
3. Keys stay in the server's settings, with names to choose from. Safe, but every new key needs a restart and access to the host.

## Rules

- Kinds: **WhatsApp** (one), **Google Sheets** (one), **any program with a key** (many). The app answers one number and shares
  sheets with one Google email, so a choice there would mean nothing.
- Keys are encrypted (AES-256-GCM) with `CONNECTIONS_KEY`, which is only on the server. They are never sent to the browser again,
  not even to an Admin. An empty field when editing keeps the old key.
- A key goes to its own site only (same scheme, name and port). Another address is refused, both on the canvas and at the call.
  Changing the site of a connection asks for the key again, or anyone who may edit could send it to a site of their own.
- Saving tests first. WhatsApp and Google are saved only when the test passes, because they take effect at once. Another
  program's key can be saved anyway: that program may be down.
- The state follows real calls too: a refused key (401 or 403) shows as failed, and a good call as working. WhatsApp and Google
  are tested every hour, because keys can end by themselves. The Dashboard names the connections that do not work.
- What the server's settings name is used while no connection of that kind is saved, so nothing breaks for those who have them.
- A connection that a live workflow needs cannot be deleted. If WhatsApp goes away, a running campaign pauses.
- Who may see and change them: the area "Connections" in Roles. Whoever may change workflows can choose a key without seeing it.

## Not in this part

Ready boxes for email, AI and Telegram; "Sign in with Google"; more than one WhatsApp number.
