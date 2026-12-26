/** A stored secret that somebody types into a field of the settings or of the memory (plan Appendix B "Redaction", §16). A person does that by
 * mistake: a key in the name of a job, in a note, in an argument of a program. The field keeps what was typed, because it is still being
 * written. Nothing else has it: no answer of the server, no sentence of the page, no console, no address of the page and no log. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { writeNote } from "../../../packages/cli/test/support/notes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** It fits into every field: a name of a webhook takes small letters, digits and dashes. */
const SECRET = "korydallos-7741-amvrosia";
const HIDDEN = "***";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = Stage.in(await Workshop.open({ keepsSecrets: true }));
  await stage.shop.scene([says(text("Γεια."))]);
  stage.shop.models({
    default: "replay/replay-model",
    providers: [
      {
        ...{
          id: "replay",
          dialect: "openai",
          base_url: "http://127.0.0.1:9/v1",
          secret: "replay-key",
        },
        models: [{ id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 }],
      },
    ],
  });
  await stage.shop.at.owner.call("trust.secret_set", { name: "probe", value: SECRET });
  const notes = [
    { rel: "10_episodic/plain.md", title: "Plain note" },
    { rel: "20_semantic/waits.md", title: "Waiting note", head: ["probation: yes"] },
  ];
  for (const note of notes) await writeNote(stage.shop, { ...note, body: "A sentence." });
  web = await stage.web();
});
test.afterAll(() => stage.close());

/** Everything that came from the server or stands somewhere, and what was sent. */
interface Heard {
  readonly answers: string[];
  readonly console: string[];
  readonly sent: string[];
}
function hears(page: Page): Heard {
  const heard: Heard = { answers: [], console: [], sent: [] };
  page.on("console", (message) => heard.console.push(message.text()));
  page.on("request", (request) => {
    if (request.method() !== "GET") heard.sent.push(request.postData() ?? "");
  });
  page.on("response", (answer) => {
    if (!answer.url().includes("/api/v1/")) return;
    // An answer that the page did not wait for has no text any more.
    void answer.text().then(
      (body) => heard.answers.push(body),
      () => {},
    );
  });
  return heard;
}

/** Every file below a folder that a program writes to tell what it has done. */
const logs = (folder: string): string[] =>
  readdirSync(folder, { withFileTypes: true, recursive: true })
    .filter((one) => one.isFile() && /\.(?:log|jsonl|txt)$/.test(one.name))
    .map((one) => join(one.parentPath, one.name));

async function isNowhere(page: Page, heard: Heard): Promise<void> {
  // The page reads again after what was done. Those answers count as well.
  await page.waitForLoadState("networkidle");
  expect(await page.locator("body").innerText()).not.toContain(SECRET);
  expect(await page.title()).not.toContain(SECRET);
  expect(page.url()).not.toContain(SECRET);
  expect(heard.answers.filter((one) => one.includes(SECRET))).toEqual([]);
  expect(heard.answers.length).toBeGreaterThan(0);
  expect(heard.console.filter((one) => one.includes(SECRET))).toEqual([]);
  expect(web.out + web.err).not.toContain(SECRET);
  const files = logs(stage.shop.at.home);
  expect(files.filter((file) => readFileSync(file, "utf8").includes(SECRET))).toEqual([]);
}

const open = async (page: Page, path: string): Promise<Heard> => {
  await signIn(page, `${new URL(web.url).origin}${path}`, await web.anotherCode());
  return hears(page);
};
const field = (page: Page, name: string | RegExp) =>
  page.getByRole("main").getByRole("textbox", { name });
const press = (page: Page, name: string | RegExp) => page.getByRole("button", { name }).click();

test.beforeEach(({ context }) => prefers(context, { language: "en" }));

test("in the name and in the words of a job", async ({ page }) => {
  const heard = await open(page, "/settings/jobs");
  await field(page, "Name").fill(`Job ${SECRET}`);
  await field(page, "When").fill("every day at 9");
  await field(page, "What the job says").fill(`Say ${SECRET}`);
  await press(page, "Look at the next moments");
  await expect(page.getByRole("button", { name: "Save the job" })).toBeVisible();
  await isNowhere(page, heard);
  await press(page, "Save the job");
  await press(page, "Yes, save this job");
  await expect(page.getByText("Saved. The job is in the list.").first()).toBeVisible();
  await expect(page.getByRole("region", { name: "Jobs" })).toContainText(`Job ${HIDDEN}`);
  await isNowhere(page, heard);
  await page.reload();
  await expect(page.getByRole("region", { name: "Jobs" })).toContainText(`Job ${HIDDEN}`);
  await isNowhere(page, heard);
  expect(heard.sent.some((one) => one.includes(SECRET))).toBe(true);
});

test("in the time and in the zone of a job", async ({ page }) => {
  const heard = await open(page, "/settings/jobs");
  await field(page, "Name").fill("Job");
  await field(page, "When").fill(`every ${SECRET}`);
  await field(page, "What the job says").fill("Say it");
  await press(page, "Look at the next moments");
  await expect(page.getByRole("alert")).toBeVisible();
  await isNowhere(page, heard);
  await field(page, "When").fill("every day at 9");
  await field(page, /zone/i).fill(SECRET);
  await press(page, "Look at the next moments");
  await expect(page.getByRole("alert")).toBeVisible();
  await isNowhere(page, heard);
});

test("in the name, in the event and in the secret of a webhook", async ({ page }) => {
  const heard = await open(page, "/settings/channels");
  await field(page, "Name").fill(SECRET);
  await field(page, "Event").fill("push");
  await press(page, "Add the webhook");
  const list = page.getByRole("region", { name: "Webhooks" });
  await expect(list).toContainText(HIDDEN);
  await isNowhere(page, heard);
  // A secret of a sender has a form of its own. What has another one is refused beside the field, and is not sent.
  await field(page, "Name").fill("other");
  await field(page, /^Secret/).fill(SECRET);
  await press(page, "Add the webhook");
  await expect(page.getByText(/^A secret begins with whsec_/)).toBeVisible();
  await isNowhere(page, heard);
});

test("in the field of a key, which is the place for it", async ({ page }) => {
  const heard = await open(page, "/settings/models");
  const keys = page.getByRole("region", { name: "Keys" });
  await keys.getByRole("textbox", { name: "Key value" }).fill(SECRET);
  await keys.getByRole("button", { name: "Save the key" }).click();
  await expect(keys.getByRole("textbox", { name: "Key value" })).toHaveValue("");
  await expect(keys).toContainText("a key is set");
  await isNowhere(page, heard);
});

test("in the name, in the program, in an argument and in the address of a tool server", async ({
  page,
}) => {
  const heard = await open(page, "/settings/tools");
  const dialog = page.getByRole("dialog");
  const add = async () => {
    await page.getByRole("main").getByRole("button", { name: "Add the server" }).first().click();
    await dialog.getByRole("button", { name: "Add the server" }).click();
  };
  await field(page, "Name of the server").fill(SECRET);
  await field(page, "Program to run").fill(`/opt/${SECRET}`);
  const lines = field(page, "Arguments, one line each");
  await lines.fill(`--header\nAuthorization: Bearer ${SECRET}`);
  await add();
  // A credential would stand in the file as it is, so this one is refused.
  await expect(dialog.getByRole("alert")).toBeVisible();
  await isNowhere(page, heard);
  await dialog.getByRole("button", { name: "Leave it as it is" }).click();
  await lines.fill(`--label=${SECRET}`);
  await add();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Servers" })).toContainText(`/opt/${HIDDEN}`);
  await isNowhere(page, heard);
  await field(page, "Name of the server").fill("by-address");
  await page.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Address" });
  await field(page, "Address").fill(`https://127.0.0.1:9/${SECRET}?key=${SECRET}`);
  await add();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await isNowhere(page, heard);
  await dialog.getByRole("button", { name: "Leave it as it is" }).click();
  await field(page, "Address").fill(`https://127.0.0.1:9/${SECRET}`);
  await add();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Servers" })).toContainText("by-address");
  await isNowhere(page, heard);
  await page.reload();
  await expect(page.getByRole("region", { name: "Servers" })).toContainText("by-address");
  await isNowhere(page, heard);
});

test("in the persona", async ({ page }) => {
  const heard = await open(page, "/settings/persona");
  await field(page, /persona/i).fill(`Be short. My key is ${SECRET}.`);
  await press(page, "Save the persona");
  await press(page, "Yes, save it");
  await expect(page.getByText("Saved. The version before is kept.").first()).toBeVisible();
  await page.reload();
  await expect(field(page, /persona/i)).toHaveValue(/My key is \*{3}/);
  await isNowhere(page, heard);
});

test("in a search of the memory, and in the title and the text of a corrected note", async ({
  page,
}) => {
  const heard = await open(page, "/learn/memory");
  await field(page, "What to look for").fill(SECRET);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("region", { name: "Results" })).toBeVisible();
  await isNowhere(page, heard);
  await field(page, "What to look for").fill("sentence");
  await page.keyboard.press("Enter");
  await press(page, /Plain note/);
  await press(page, "Correct this note");
  const form = page.getByRole("form", { name: "Correct this note" });
  await form.getByRole("textbox", { name: "Title" }).fill(`Title ${SECRET}`);
  await form.getByRole("textbox", { name: "The text" }).fill(`Text ${SECRET}`);
  await press(page, "Send the correction");
  await expect(page.getByRole("status").filter({ hasText: "Corrected" })).toBeVisible();
  await isNowhere(page, heard);
});

test("in the reason of a no in the inbox", async ({ page }) => {
  const heard = await open(page, "/learn/memory/inbox");
  await press(page, "Refuse: Waiting note");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Why" }).fill(`Because of ${SECRET}`);
  await dialog.getByRole("button", { name: "Refuse this note" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Refused" })).toBeVisible();
  await isNowhere(page, heard);
});
