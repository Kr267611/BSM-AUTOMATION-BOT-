# Marketing: everything on one page

**Why.** A series of WhatsApp messages to old parties used to need several places: contacts here, a drawing in Automations or in
another program, a sheet for the answers. The people who run it want one page that does it all.

**What people get.** *Marketing* in the menu: the parties with their permission and group, the messages, one switch, what went
out, and who answered. A party that answers is marked Hot, and the team goes on with it in Live chat.

## Approaches

1. **One page with its own small sender** (chosen). Whoever opens it sees parties, messages and the switch, and nothing else.
2. Three workflows in Automations. It works, but permission, order and answers are spread over boxes, fields and segments.
3. A campaign each week. Someone has to make 12 of them for each group, and leave out by hand who has answered.

## Rules

- **Who gets a message:** permission is Yes, no STOP, not Hot, Stop or Cold, the last one was at least 6 days ago, and fewer than
  3 failures one after the other. Hot stops the series because the team is talking; setting Warm lets it go on.
- **Which one:** the first approved message of the group's order that this party has not got. So the order can change at any time.
- **How many:** up to a number per sending day. Parties whose series is running come first, those with a problem last.
- **When:** on the chosen days at one time, Indian time. A start that the server missed by more than 2 hours is left out. *Send now*
  does the same at once, for today's parties or a server that was asleep.
- **Nothing goes out twice.** A party is claimed before the send, and the message has a `ref` of party and template. After a crash the
  message counts as sent, because it may have arrived.
- A failure that WhatsApp reports later takes the message back, so that the party can get it the next time. A problem of the whole
  account (token, payment) ends the day's sending and is shown on the page.
- **Any answer** marks the party Hot and is shown on the page. STOP and "Not interested" end the offers, as everywhere.
- **The file** has a sheet with parties and a sheet with messages; both are read by their headings. An empty cell changes nothing.
  Messages become draft templates; under the same name, a draft becomes what the file says, and one that Meta has stays as it is.
- It cannot be switched on while WhatsApp is not connected, a message still waits for Meta, or a workflow that is on sends the same
  messages.
- Who may: "Bulk campaigns". The list shows only the parties this person may see.

## Not in this part

More than one series, other languages per party, and reading the answers with AI.
