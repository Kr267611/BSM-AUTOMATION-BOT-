# WhatsApp platform: design

Date: 2026-12-25. Status: approved in chat (canvas builder chosen).

This repository is public. Phone numbers, party data, sheet links, staff names and the PRD itself stay out of it.

## Why

The company uses com.bot for WhatsApp campaigns, button replies, a complaint bot and a team inbox. Staff cannot change
the bot logic themselves, and the data sits with the vendor. We build our own platform so that the office can change a
bot in minutes and own every contact, reply and complaint.

## Goals

- Staff draw and change bots on a canvas, and try them on a test phone in the app before switching them on.
- A party who taps a button gets the right reply, and the tap lands in the database and a Google Sheet.
- Later: contacts, campaigns, templates and a team inbox, so the number can leave com.bot.

## Non-goals

Wallet, affiliate pages, AI template builder, RCS, Instagram, payments, mini-apps, multi-company support.

## What would make it a failure

- A party who said "Not interested" or STOP gets a marketing message.
- A server restart loses taps, or a repeated delivery sends the same reply twice.
- Someone switches on a bot with half-written replies.

## Approaches

| Approach | Trade-off |
|-|-|
| **Canvas (chosen)** | One drawing tool covers button replies, long question flows and automations. More work to build. |
| Simple form (trigger + list of actions) | Quick, enough for five button replies. Cannot express the complaint bot's branches, retries and jumps. |
| n8n for the logic, own screens for the rest | Little code, but the logic sits in a second tool that staff would also have to learn and we would have to host. |

## Order of work

| Part | Contents |
|-|-|
| 1 | Login and roles, bot canvas, test phone, bot engine, incoming webhook, button replies, Google Sheets rows, message log |
| 2 | Contact import, custom fields, segments, complaint records, complaint bot |
| 3 | Templates with sync, campaigns with reports, automations (webhook start, date maths, send template) |
| 4 | Live Chat with the 24-hour lock, canned replies, assignment; move the number |

The canvas moved from Part 2 to Part 1: the button replies need an editor anyway, and the canvas is that editor.

## How it works

- **Stack:** React, Express, MongoDB, TypeScript; one always-on service that also serves the web app.
- **A bot is a drawing:** boxes and lines. The start box holds the words or buttons that start it. Boxes in Part 1:
  Start, Send message, Ask question, Save value, Check value, Number counter, Google Sheet row, Go to, Alert team,
  Hand over.
- **One engine, two users of it:** the engine only talks to the outside through a small set of functions (send, save, add row,
  alert...). Live chats plug in the real ones. The test phone plugs in ones that only show what would happen, so
  testing never messages anyone or writes a sheet.
- **Which bot answers:** exact words or a button first, then "contains", then "first message of the day". A party in the
  middle of a question stays in it, unless they tap a button or type exact words that belong to another bot and do not
  answer the question.
- **Nothing gets lost:** each webhook call is stored first, answered with 200, then processed; unprocessed ones are retried.
  The WhatsApp message ID stops a repeat from being answered twice.
- **Sheets:** rows go through a waiting list with retries, so a Google outage never holds up a reply. Values are matched
  to the sheet's header names and written as plain text, so a party cannot inject a formula.
- **Hand over:** the chat is assigned and only exact words or buttons get a bot reply until someone marks it done, or 24
  hours pass.

## Rules

- Free text goes out only within 24 hours of the party's last message. Older webhook deliveries are logged, not answered.
- "STOP", "Stop promotions", "Not interested" or Engagement = Stop marks the contact as opted out. Marketing sends must check this.
- A bot with errors cannot be switched on, and a live bot cannot be saved with errors. Text in `[[double brackets]]`
  counts as a blank still to fill.
- Two live bots cannot share the same exact words.
- Admin and MIS build bots. Sales and CRM see only chats assigned to them. Only Admin manages the team.
- A contact is known by phone number or by WhatsApp's user ID. WhatsApp leaves the phone number out for people who use a
  username, so the number cannot be required.

## Connecting WhatsApp

- **Meta Cloud API:** receive (signature checked) and send. Built and tested against the documented format.
- **com.bot:** receive on a secret URL. Its payload format is not published, so calls are stored as they arrive; those in
  Meta's format are processed, others show as "not understood" with their raw content, and the mapping is written from a
  real sample. Sending through com.bot needs its API key and docs.

## Left to the builder

Colours, spacing, icon choice, file layout.
