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

## WhatsApp with two keys

People had to copy two IDs from Meta, and an address and a verify token to it. Meta tells or takes all four by itself, so the
dialog asks for the access token and the app secret only.

- The token's own description (`debug_token`) names its WhatsApp accounts, when it ends, and which rights it has. One number is
  taken at once, several are offered in a list. When Meta names no account, the two IDs can be typed.
- Saving then gives the Meta app our address (`<app>/subscriptions`) and subscribes it to the account
  (`<account>/subscribed_apps`). Meta's pages disagree on whether the first call is open to WhatsApp, so a refusal is shown as
  the reason, sending still works, and the steps by hand stay on the page WhatsApp number.
- Two things could disturb another program. A Meta app that sends its messages elsewhere is never changed: it needs an app of
  its own. When another app is subscribed to the account, both would get the messages, so a person has to press the button.
- The hourly test looks whether messages still come in. The Dashboard says when they do not, and when the token ends within a week.

## Not in this part

Ready boxes for email, AI and Telegram; "Sign in with Google"; more than one WhatsApp number.
