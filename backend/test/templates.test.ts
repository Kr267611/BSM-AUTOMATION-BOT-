import assert from "node:assert/strict";
import { test } from "node:test";
import { emptyTemplate, plainText, slotsOf, templateProblems, type TemplateContent } from "../../shared/template.ts";
import { Campaign, Contact, Template } from "../src/models.ts";
import { checkPending, syncTemplates, templateSend, valuesFor } from "../src/services/templates.ts";
import { metaAccount, type MetaTemplate } from "../src/whatsapp/account.ts";
import { useApp } from "./app.ts";

const { api, login, upload, world, deps } = useApp();

const content = (change: Partial<TemplateContent> = {}): TemplateContent => ({ ...emptyTemplate(), body: "Hello {{1}}, new silks from {{2}} are here.", samples: { "body:1": "Ravi", "body:2": "Surat" }, ...change });
const body = (change: object = {}) => ({ name: "new_silks", language: "en", category: "MARKETING", content: content(), fileId: null, ...change });

test("Meta's rules are checked before Meta sees the template", () => {
  assert.deepEqual(templateProblems("new_silks", content()), []);
  const says = (change: Partial<TemplateContent>, pattern: RegExp, name = "ok") => assert.ok(templateProblems(name, content(change)).some((p) => pattern.test(p)), `${pattern}: ${JSON.stringify(templateProblems(name, content(change)))}`);
  says({}, /small letters/, "New Silks");
  says({ body: "{{1}} hello" }, /very start or end/);
  says({ body: "Hello {{1}}." }, /very start or end/);
  says({ body: "Hi {{1}} and {{3}} now" }, /without leaving one out/);
  says({ body: "Hi {{1} there" }, /unfinished/);
  says({ samples: { "body:1": "Ravi" } }, /example for every blank/);
  says({ body: "x".repeat(1025) }, /1025 characters/);
  says({ header: { kind: "text", text: "" } }, /Write the heading/);
  says({ buttons: [{ kind: "url", text: "Shop", value: "example.com" }] }, /full link/);
  says({ buttons: [{ kind: "phone", text: "Call", value: "98" }] }, /full phone/);
  says({ buttons: [{ kind: "reply", text: "Yes", value: "" }, { kind: "reply", text: "yes ", value: "" }] }, /twice/);
  says({ buttons: [{ kind: "reply", text: "A", value: "" }, { kind: "phone", text: "B", value: "919800000001" }, { kind: "reply", text: "C", value: "" }] }, /together/);
});

test("blanks are found, filled and sent in Meta's form", async () => {
  const c = content({ header: { kind: "text", text: "For {{1}}" }, body: "Hi {{2}} and {{1}}!", footer: "Reply STOP", buttons: [{ kind: "reply", text: "Yes", value: "" }, { kind: "url", text: "Shop", value: "https://example.com/{{1}}" }] });
  assert.deepEqual(slotsOf(c).map((s) => s.key), ["header:1", "body:1", "body:2", "button1:1"]);
  const contact = await Contact.create({ phone: "1", name: "Ravi", city: "" });
  const given = { "header:1": { field: "name", text: "" }, "body:1": { field: "city", text: "your city" }, "body:2": { field: null, text: "two\n lines" }, "button1:1": { field: null, text: "a1" } };
  const { values, missing } = valuesFor(c, given, contact);
  assert.deepEqual([values, missing], [{ "header:1": "Ravi", "body:1": "your city", "body:2": "two lines", "button1:1": "a1" }, null]);
  assert.equal(plainText(c, values), "For Ravi\n\nHi two lines and your city!\n\nReply STOP");
  assert.deepEqual(templateSend({ name: "t", language: "en", content: c, named: false }, values, null), {
    name: "t", language: { code: "en" }, components: [
      { type: "header", parameters: [{ type: "text", text: "Ravi" }] }, { type: "body", parameters: [{ type: "text", text: "your city" }, { type: "text", text: "two lines" }] },
      { type: "button", sub_type: "url", index: "1", parameters: [{ type: "text", text: "a1" }] },
    ],
  });
  assert.match(valuesFor(c, { ...given, "body:1": { field: "city", text: "" } }, contact).missing!, /\{\{1\}\}/);
  const picture = templateSend({ name: "t", language: "en", content: content({ header: { kind: "image", text: "" }, body: "Hi" }), named: false }, {}, { waId: "m1", name: "a.jpg" });
  assert.deepEqual(picture.components, [{ type: "header", parameters: [{ type: "image", image: { id: "m1" } }] }]);
  const named = templateSend({ name: "t", language: "en", content: content({ body: "Hi {{first}} there" }), named: true }, { "body:first": "Ravi" }, null);
  assert.deepEqual(named.components, [{ type: "body", parameters: [{ type: "text", parameter_name: "first", text: "Ravi" }] }]);
});

test("a template from draft to Meta and back", async () => {
  const { cookie } = await login("MIS");
  const picture = await upload(cookie, "silk.jpg", "image/jpeg");
  const made = await api(cookie, "POST", "/api/templates", body({ content: content({ header: { kind: "image", text: "" }, buttons: [{ kind: "phone", text: "Call", value: "+91 98000 00001" }, { kind: "url", text: "Shop", value: "https://example.com/{{1}}" }], samples: { "body:1": "Ravi", "body:2": "Surat", "button1:1": "a1" } }) }));
  assert.deepEqual([made.status, made.body.status], [201, "Draft"]);
  const url = `/api/templates/${made.body.id}`;
  assert.match((await api(cookie, "POST", `${url}/submit`)).body.error, /sample picture/);
  assert.equal((await api(cookie, "PUT", url, { ...body(), content: made.body.content, fileId: picture.body.id })).status, 200);
  assert.equal((await api(cookie, "POST", `${url}/submit`)).body.status, "Pending");
  assert.deepEqual(world.submitted[0], { id: null, template: { name: "new_silks", language: "en", category: "MARKETING", components: [
    { type: "HEADER", format: "IMAGE", example: { header_handle: ["handle"] } },
    { type: "BODY", text: "Hello {{1}}, new silks from {{2}} are here.", example: { body_text: [["Ravi", "Surat"]] } },
    { type: "BUTTONS", buttons: [{ type: "PHONE_NUMBER", text: "Call", phone_number: "+919800000001" }, { type: "URL", text: "Shop", url: "https://example.com/{{1}}", example: ["https://example.com/a1"] }] },
  ] } });
  assert.equal((await api(cookie, "PUT", url, body())).status, 409);

  const { metaId } = (await Template.findById(made.body.id))!;
  world.theirs.push({ id: metaId!, name: "new_silks", language: "en", status: "REJECTED", category: "MARKETING", rejected_reason: "TAG_CONTENT_MISMATCH", components: [{ type: "BODY", text: "Hello {{1}} and all" }] });
  await checkPending(deps.account);
  const [row] = (await api(cookie, "GET", "/api/templates")).body.items;
  assert.deepEqual([row.status, row.reason, row.content.samples["body:1"]], ["Rejected", "Tag content mismatch", "Ravi"]);
  // Meta keeps the name; a new try goes to the same template.
  const changed = await api(cookie, "PUT", url, body({ name: "other" }));
  assert.equal(changed.body.name, "new_silks");
  await api(cookie, "POST", `${url}/submit`);
  assert.equal(world.submitted[1]!.id, metaId);
});

test("templates that Meta already has are brought in, with what this app cannot send", async () => {
  const { cookie } = await login("Admin");
  const t = (change: Partial<MetaTemplate>): MetaTemplate => ({ id: "1", name: "a", language: "en", status: "APPROVED", category: "MARKETING", components: [{ type: "BODY", text: "Hi" }], ...change });
  await Template.create({ name: "mine", language: "en", category: "UTILITY", content: content() });
  world.theirs.push(t({}), t({ id: "2", name: "b", components: [{ type: "BODY", text: "Hi" }, { type: "CAROUSEL" }] }), t({ id: "3", name: "c", category: "AUTHENTICATION" }), t({ id: "4", name: "d", status: "LIMIT_EXCEEDED", parameter_format: "NAMED", components: [{ type: "BODY", text: "Hi {{first}} there" }, { type: "BUTTONS", buttons: [{ type: "COPY_CODE" }] }] }));
  assert.equal((await api(cookie, "POST", "/api/templates/sync")).status, 200);
  await syncTemplates(deps.account!);
  const all = await Template.find().sort({ name: 1 });
  assert.deepEqual(all.map((x) => [x.name, x.status, x.unsupported]), [
    ["a", "Approved", null], ["b", "Approved", "It has a part that this app cannot send yet: carousel."], ["c", "Approved", "Templates for login codes cannot be sent from here."],
    ["d", "Disabled", "It has a part that this app cannot send yet: copy code."], ["mine", "Draft", null],
  ]);
  assert.equal(all[3]!.named, true);
  world.theirs[0]!.components = [{ type: "BODY", text: "Hi {{1}} from {{2}}", example: { body_text: [["Ravi", "Surat"]] } }];
  world.theirs.length = 1;
  await syncTemplates(deps.account!);
  assert.equal((await Template.findOne({ name: "b" }))!.status, "Disabled");
  assert.deepEqual((await Template.findOne({ name: "a" }))!.content.samples, { "body:1": "Ravi", "body:2": "Surat" });
});

test("a template that a campaign still needs stays", async () => {
  const [admin, sales] = [await login("Admin"), await login("Sales")];
  const t = await Template.create({ name: "a", language: "en", category: "MARKETING", content: content(), status: "Approved", metaId: "1" });
  const c = await Campaign.create({ name: "Diwali", templateId: t._id, templateName: "a", audience: { kind: "all" }, createdBy: admin.id, status: "Scheduled" });
  assert.equal((await api(sales.cookie, "DELETE", `/api/templates/${t._id}`)).status, 403);
  assert.equal((await api(sales.cookie, "GET", "/api/templates")).body.items.length, 1);
  assert.match((await api(admin.cookie, "DELETE", `/api/templates/${t._id}`)).body.error, /Diwali/);
  await Campaign.updateOne({ _id: c._id }, { status: "Done" });
  assert.equal((await api(admin.cookie, "DELETE", `/api/templates/${t._id}`)).status, 200);
});

test("Meta's account: pages of templates, the sample picture, and a file for sending", async () => {
  const calls: { url: string; method: string; auth: string | null; body: unknown }[] = [];
  const answers: object[] = [
    { data: [{ id: "1" }], paging: { next: "x", cursors: { after: "abc" } } }, { data: [{ id: "2" }], paging: {} },
    { id: "app9" }, { id: "upload:55" }, { h: "handle" }, { id: "media1" },
  ];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, method: init.method!, auth: new Headers(init.headers).get("authorization"), body: init.body });
    return Response.json(answers.shift());
  }) as typeof fetch;
  const account = metaAccount({ token: "T", phoneNumberId: "111", version: "v1", baseUrl: "https://meta", businessId: "waba", fetchFn });
  assert.deepEqual((await account.templates()).map((t) => t.id), ["1", "2"]);
  assert.match(calls[1]!.url, /^https:\/\/meta\/v1\/waba\/message_templates\?.*after=abc/);
  const file = { name: "a b.jpg", mime: "image/jpeg", data: Buffer.from("xyz") };
  assert.equal(await account.sample(file), "handle");
  assert.deepEqual(calls.slice(2).map((c) => [c.method, c.url, c.auth]), [
    ["GET", "https://meta/v1/app", "Bearer T"], ["POST", "https://meta/v1/app9/uploads?file_name=a+b.jpg&file_length=3&file_type=image%2Fjpeg", "Bearer T"], ["POST", "https://meta/v1/upload:55", "OAuth T"],
  ]);
  assert.equal(await account.upload(file), "media1");
  const form = calls.at(-1)!.body as FormData;
  assert.deepEqual([form.get("messaging_product"), form.get("type"), (form.get("file") as { name: string }).name], ["whatsapp", "image/jpeg", "a b.jpg"]);
});
