/** Templates: kept here, checked and approved by Meta. */
import type { TemplateRow } from "../../../shared/api.ts";
import { MEDIA_HEADERS, slotsOf, templateProblems, type Category, type HeaderKind, type Slot, type SlotValue, type TemplateButton, type TemplateContent, type TemplateStatus, cleanValue } from "../../../shared/template.ts";
import { HttpError } from "../http.ts";
import { Campaign, Series, Template, Workflow, type ContactDoc, type TemplateDoc, type TemplateFields } from "../models.ts";
import type { Account, MetaTemplate } from "../whatsapp/account.ts";
import type { TemplateSend } from "../whatsapp/sender.ts";
import { fieldsOf } from "./contacts.ts";
import { readFile } from "./files.ts";

export const templateRow = (t: TemplateDoc): TemplateRow => ({
  id: String(t._id), name: t.name, language: t.language, category: t.category, status: t.status, content: t.content, fileId: t.fileId ? String(t.fileId) : null,
  reason: t.reason, unsupported: t.unsupported, updatedAt: t.updatedAt.toISOString(),
});

export async function findTemplate(id: string): Promise<TemplateDoc> {
  const template = await Template.findById(id);
  if (!template) throw new HttpError(404, "This template no longer exists.");
  return template;
}

export function connected(account: Account | null | undefined): Account {
  if (!account?.hasTemplates) throw new HttpError(409, "Templates need the WhatsApp Business account. Open Automations, then Connections.");
  return account;
}

/** Sends the template to Meta, which approves or rejects it, often within minutes. */
export async function submitTemplate(template: TemplateDoc, account: Account) {
  if (!["Draft", "Rejected", "Paused"].includes(template.status)) throw new HttpError(409, "This template is already at Meta.");
  const problems = templateProblems(template.name, template.content);
  if (MEDIA_HEADERS.includes(template.content.header.kind) && !template.fileId) problems.push("Add a sample picture or file for the heading.");
  if (problems.length) throw new HttpError(422, problems[0]!);
  try {
    const handle = template.fileId ? await account.sample(await readFile(template.fileId)) : null;
    const { id, status } = await account.submit(template.metaId, { name: template.name, language: template.language, category: template.category, components: toMeta(template.content, handle) });
    template.set({ metaId: id, status: STATUS[status] ?? "Pending", reason: null });
  } catch (e) {
    throw e instanceof HttpError ? e : new HttpError(409, `Meta did not take the template. ${e instanceof Error ? e.message : ""}`);
  }
  return template.save();
}

const STATUS: Record<string, TemplateStatus> = { APPROVED: "Approved", PENDING: "Pending", IN_APPEAL: "Pending", REJECTED: "Rejected", PAUSED: "Paused" };

/** Brings in every template of the account with its state. Drafts stay as they are. */
export async function syncTemplates(account: Account) {
  const theirs = await account.templates();
  for (const t of theirs) {
    const known = await Template.findOne({ $or: [{ metaId: t.id }, { name: t.name, language: t.language }] });
    const change: Partial<TemplateFields> = {
      name: t.name, language: t.language, metaId: t.id, status: STATUS[t.status] ?? "Disabled", category: t.category as Category,
      reason: t.rejected_reason && t.rejected_reason !== "NONE" ? readable(t.rejected_reason) : null,
      named: t.parameter_format === "NAMED", unsupported: unsupportedPart(t), content: fromMeta(t, known?.content),
    };
    await (known ? known.set(change).save() : Template.create(change));
  }
  await Template.updateMany({ metaId: { $ne: null, $nin: theirs.map((t) => t.id) } }, { status: "Disabled", reason: "It is no longer at Meta" });
}

/** Asks Meta about templates that wait for an answer. */
export async function checkPending(account: Account | null | undefined) {
  if (account?.hasTemplates && await Template.exists({ status: "Pending" })) await syncTemplates(account);
}

/** "TAG_CONTENT_MISMATCH" as "Tag content mismatch". */
const readable = (reason: string) => { const text = reason.replaceAll("_", " ").toLowerCase(); return text[0]!.toUpperCase() + text.slice(1); };

export async function deleteTemplate(template: TemplateDoc, account: Account | null | undefined) {
  const used = await Campaign.findOne({ templateId: template._id, status: { $in: ["Scheduled", "Running", "Paused"] } });
  if (used) throw new HttpError(409, `The campaign "${used.name}" still needs this template.`);
  const workflow = await Workflow.findOne({ active: true, "flow.boxes.data.templateId": String(template._id) });
  if (workflow) throw new HttpError(409, `The workflow "${workflow.name}" still needs this template.`);
  const series = await Series.findOne({ active: true }).lean();
  if (series && Object.values(series.groups).some((g) => g.order.includes(String(template._id)))) throw new HttpError(409, "Marketing still needs this template. Take it out there first.");
  if (template.metaId && template.status !== "Disabled") {
    try { await connected(account).removeTemplate(template.metaId, template.name); } catch (e) { throw e instanceof HttpError ? e : new HttpError(409, `Meta did not delete it. ${e instanceof Error ? e.message : ""}`); }
  }
  await template.deleteOne();
}

const BUTTON_KINDS: Record<string, TemplateButton["kind"]> = { QUICK_REPLY: "reply", URL: "url", PHONE_NUMBER: "phone" };

function toMeta({ header, body, footer, buttons, samples }: TemplateContent, handle: string | null): object[] {
  const slots = slotsOf({ header, body, footer, buttons, samples });
  const examples = (where: Slot["where"], button?: number) => slots.filter((s) => s.where === where && s.button === button).map((s) => samples[s.key]!.trim());
  const [inHeader, inBody] = [examples("header"), examples("body")];
  return [
    ...(header.kind === "text" ? [{ type: "HEADER", format: "TEXT", text: header.text.trim(), ...(inHeader.length ? { example: { header_text: inHeader } } : {}) }] : []),
    ...(handle ? [{ type: "HEADER", format: header.kind.toUpperCase(), example: { header_handle: [handle] } }] : []),
    { type: "BODY", text: body.trim(), ...(inBody.length ? { example: { body_text: [inBody] } } : {}) },
    ...(footer.trim() ? [{ type: "FOOTER", text: footer.trim() }] : []),
    ...(buttons.length ? [{ type: "BUTTONS", buttons: buttons.map((b, i) => {
      const text = b.text.trim(), value = b.value.trim();
      if (b.kind === "reply") return { type: "QUICK_REPLY", text };
      if (b.kind === "phone") return { type: "PHONE_NUMBER", text, phone_number: `+${value.replace(/\D/g, "")}` };
      const sample = examples("button", i)[0];
      return { type: "URL", text, url: value, ...(sample ? { example: [value.replace(/\{\{1\}\}/, sample)] } : {}) };
    }) }] : []),
  ];
}

function fromMeta(t: MetaTemplate, before: TemplateContent | undefined): TemplateContent {
  const part = (type: string) => t.components.find((c) => c.type === type);
  const header = part("HEADER");
  const format = header?.format?.toLowerCase() as HeaderKind | undefined;
  const content: TemplateContent = {
    header: { kind: format && ["text", "image", "video", "document"].includes(format) ? format : "none", text: header?.text ?? "" },
    body: part("BODY")?.text ?? "", footer: part("FOOTER")?.text ?? "",
    buttons: (part("BUTTONS")?.buttons ?? []).map((b) => ({ kind: BUTTON_KINDS[b.type] ?? "reply", text: b.text ?? "", value: b.url ?? b.phone_number ?? "" })),
    samples: {},
  };
  // Meta gives its examples in the order of the blanks.
  const examples = { header: part("HEADER")?.example?.header_text, body: (part("BODY")?.example?.body_text as unknown[] | undefined)?.[0], button: undefined };
  const place = { header: 0, body: 0, button: 0 };
  for (const { key, where } of slotsOf(content)) {
    const given = (examples[where] as unknown[] | undefined)?.[place[where]++];
    content.samples[key] = before?.samples[key] ?? (typeof given === "string" ? given : "");
  }
  return content;
}

function unsupportedPart(t: MetaTemplate): string | null {
  if (t.category === "AUTHENTICATION") return "Templates for login codes cannot be sent from here.";
  const odd = t.components.find((c) => !["HEADER", "BODY", "FOOTER", "BUTTONS"].includes(c.type))?.type
    ?? t.components.find((c) => c.format && !["TEXT", "IMAGE", "VIDEO", "DOCUMENT"].includes(c.format))?.format
    ?? t.components.flatMap((c) => c.buttons ?? []).find((b) => !(b.type in BUTTON_KINDS))?.type;
  return odd ? `It has a part that this app cannot send yet: ${readable(odd).toLowerCase()}.` : null;
}

/** What goes into each blank, as Meta takes it. A blank that stays empty is named in `missing`. */
export function valuesFrom(content: TemplateContent, texts: Record<string, string>): { values: Record<string, string>; missing: string | null } {
  const values: Record<string, string> = {};
  for (const { key, name } of slotsOf(content)) {
    values[key] = cleanValue(texts[key] ?? "");
    if (!values[key]) return { values, missing: `Nothing to put into {{${name}}}` };
  }
  return { values, missing: null };
}

/** The same for one party of a campaign. */
export function valuesFor(content: TemplateContent, given: Record<string, SlotValue>, contact: ContactDoc) {
  const fields = fieldsOf(contact);
  return valuesFrom(content, Object.fromEntries(Object.entries(given).map(([key, { field, text }]) => [key, (field && fields[field]) || text])));
}

export function templateSend(t: Pick<TemplateFields, "name" | "language" | "content" | "named">, values: Record<string, string>, headerFile: { waId: string; name: string } | null): TemplateSend {
  const slots = slotsOf(t.content);
  const texts = (where: Slot["where"]) => slots.filter((s) => s.where === where).map((s) => ({ type: "text", ...(t.named && where !== "button" ? { parameter_name: s.name } : {}), text: values[s.key]! }));
  const kind = t.content.header.kind;
  return {
    name: t.name, language: { code: t.language },
    components: [
      ...(headerFile ? [{ type: "header", parameters: [{ type: kind, [kind]: { id: headerFile.waId, ...(kind === "document" ? { filename: headerFile.name } : {}) } }] }] : []),
      ...(texts("header").length ? [{ type: "header", parameters: texts("header") }] : []),
      ...(texts("body").length ? [{ type: "body", parameters: texts("body") }] : []),
      ...slots.filter((s) => s.where === "button").map((s) => ({ type: "button", sub_type: "url", index: String(s.button), parameters: [{ type: "text", text: values[s.key]! }] })),
    ],
  };
}
