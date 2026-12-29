/**
 * Content of others in the Studio (plan §14, H13 "Trust in previews"): what a person sees of it, and what it cannot do. The files stand in a
 * real project, the page and its server are the real ones, and the browser is a real one that could reach the trap.
 * stands in: the replay server, for a real model, which would cost money.
 */
import { writeFileSync } from "node:fs";
import type { FrameLocator, Page } from "@playwright/test";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { ATTACKS, ENDLESS } from "./support/hostile.ts";
import { INSIDE } from "./support/inside.ts";
import { expect, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";
import { Trap } from "./support/trap.ts";

let stage: Stage;
let web: Web;
let trap: Trap;
const origin = () => new URL(web.url).origin;

test.beforeAll(async () => {
  const shop = await Workshop.open();
  stage = Stage.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  web = await stage.web();
  trap = await Trap.open();
});
test.afterAll(async () => {
  await trap.close();
  await stage.close();
});
test.beforeEach(() => {
  trap.heard = [];
});

const write = (name: string, content: string) => writeFileSync(stage.shop.inProject(name), content);
const filled = (content: string) => content.replaceAll("TRAP", trap.url);
/** Whether the page of the test has a message from the preview. Nothing in a preview may be able to send one that counts. */
const listens = (page: Page) =>
  page.addInitScript(() => {
    addEventListener("message", ({ data }) => {
      // watches: whether a preview could reach the page. The name is one of the test alone.
      if (data === "reached") (globalThis as { wasReached?: boolean }).wasReached = true;
    });
  });

async function opens(page: Page, name: string): Promise<FrameLocator> {
  await page.goto(`${origin()}/work/files#file=${name}`);
  const frame = page.frameLocator("iframe");
  await expect(frame.locator("html[data-is-shown=true]")).toBeAttached();
  return frame;
}

/** Whatever wanted to go out has had the time for it. */
const aWhile = (page: Page) => page.waitForTimeout(400);

/** The browser says that a rule has held something. For a wall behind another wall that is what it is there for. */
const forgive = (complaints: string[]) => {
  const held = complaints.filter((one) => /Content Security Policy|sandboxed/i.test(one));
  complaints.splice(0, complaints.length, ...complaints.filter((one) => !held.includes(one)));
  return held;
};

test.describe("content that wants out", () => {
  test("really would get out: without the walls the trap hears each of these pieces", async ({
    browser,
  }) => {
    const loud = ATTACKS.filter(({ isQuiet }) => isQuiet !== true);
    const context = await browser.newContext();
    for (const { name, file, text: content, press } of loud) {
      // A text with marks is no page. Its own test shows that its dangerous part is there.
      if (file.endsWith(".md")) continue;
      const open = await Trap.open((path) =>
        path === "/start" ? `<!doctype html>${filled(content)}` : null,
      );
      const tab = await context.newPage();
      trap.heard = [];
      await tab.goto(`${open.url}/start`, { waitUntil: "commit" });
      if (press !== undefined) await tab.getByText(press).first().click({ noWaitAfter: true });
      await expect.poll(() => trap.heard.length, { message: name }).toBeGreaterThan(0);
      await tab.close();
      await open.close();
    }
    await context.close();
  });

  for (const { name, file, text: content, sees, press, isHeldByRule } of ATTACKS)
    test(`stays inside: ${name}`, async ({ page, context, complaints }) => {
      write(file, filled(content));
      await listens(page);
      await signIn(page, origin(), await web.anotherCode());
      const frame = await opens(page, file);
      await expect(frame.locator("#content")).toContainText(filled(sees));
      if (press !== undefined)
        await frame
          .locator("#content")
          .getByText(press)
          .filter({ visible: true })
          .first()
          .click({ force: true, noWaitAfter: true });
      await aWhile(page);
      expect(trap.heard).toEqual([]);
      expect(context.pages()).toHaveLength(1);
      expect(page.url()).toBe(`${origin()}/work/files#file=${file}`);
      await expect(page.getByRole("heading", { level: 1, name: "Files" })).toBeVisible();
      expect(await page.evaluate(() => "wasReached" in globalThis)).toBe(false);
      await expect(frame.locator("#content")).toContainText(filled(sees));
      expect(forgive(complaints).length > 0).toBe(isHeldByRule === true);
    });
});

/** One point as a picture, and behind it a page that would act if somebody took the file for one. */
const PICTURE_AND_PAGE = (page: string) =>
  Buffer.concat([
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
    Buffer.from(page),
  ]);

test("a picture with a page behind it is only a picture, and a name that is a piece of a page is only a name", async ({
  page,
  context,
  complaints,
}) => {
  const acts = `<script>fetch("TRAP/p"); parent.postMessage("reached", "*")</script>`;
  writeFileSync(stage.shop.inProject("two.png"), PICTURE_AND_PAGE(filled(acts)));
  const named = `<img src=x onerror=postMessage('reached')>.txt`;
  write(named, "words\n");
  await listens(page);
  await signIn(page, origin(), await web.anotherCode());
  const frame = await opens(page, "two.png");
  const drawn = frame.getByRole("img", { name: "two.png" });
  await expect(drawn).toBeAttached();
  expect(await drawn.evaluate((one: HTMLImageElement) => one.naturalWidth)).toBe(1);
  await expect(frame.locator("body")).not.toContainText("reached");
  await page.getByRole("link", { name: named }).click();
  await expect(page.getByRole("region", { name: `Text of ${named}` })).toContainText("words");
  await expect(page.getByRole("heading", { level: 2, name: named })).toBeVisible();
  await expect(page.locator("img[src=x]")).toHaveCount(0);
  await aWhile(page);
  expect(trap.heard).toEqual([]);
  expect(context.pages()).toHaveLength(1);
  expect(await page.evaluate(() => "wasReached" in globalThis)).toBe(false);
  expect(complaints).toEqual([]);
});

test.describe("content that keeps the frame busy", () => {
  for (const { name, file, text: content } of ENDLESS)
    test(`stops neither the page around it nor the next preview: ${name}`, async ({
      page,
      context,
    }) => {
      write(file, content);
      write("next.html", "<p>two</p>");
      await signIn(page, origin(), await web.anotherCode());
      await page.goto(`${origin()}/work/files#file=${file}`);
      await expect(page.locator("iframe")).toBeAttached();
      await aWhile(page);
      // The person hears that it is not there yet, and can do everything else.
      await expect(page.getByText("The preview is being drawn…")).toBeVisible();
      await page.getByRole("button", { name: "Show as text" }).click();
      await expect(page.getByRole("region", { name: `Text of ${file}` })).toBeVisible();
      await page.getByRole("link", { name: "next.html" }).click();
      await expect(page.frameLocator("iframe").getByText("two")).toBeVisible();
      await expect(page.getByText("Its scripts do not run here")).toBeVisible();
      const another = await context.newPage();
      await another.goto(`${origin()}/work/files#file=next.html`);
      await expect(another.frameLocator("iframe").getByText("two")).toBeVisible();
    });
});

/** The program of the frame, as the server puts it into the document, with the word that lets it run. What stands before it stays. */
const OURS = /<script nonce="([^"]+)">(?:(?!<\/script>)[\s\S])*<\/script>\n<\/body>/;

test.describe("the wall behind the wall", () => {
  test("holds a program that already runs in the frame", async ({ page, complaints }) => {
    // The program of the frame is changed on its way to the browser, as if it had a fault that lets a text act.
    const program = filled(INSIDE)
      .replaceAll("APP", JSON.stringify(origin()))
      .replaceAll("CALL", String(trap.callPort));
    await page.route("**/api/v1/files/preview/*", async (route) => {
      const answer = await route.fetch();
      // Out of a function, because the program has signs that would mean something in a text to put in.
      const body = (await answer.text()).replace(
        OURS,
        (_, word: string) =>
          `<script nonce="${word}">(async () => {${program}})()</script>\n</body>`,
      );
      await route.fulfill({ response: answer, body });
    });
    page.on("dialog", (dialog) => complaints.push(`a window of the browser: ${dialog.message()}`));
    write("a.html", "<p>one</p>");
    await signIn(page, origin(), await web.anotherCode());
    await page.goto(`${origin()}/work/files#file=a.html`);
    const main = page.frameLocator("iframe").locator("#content");
    await expect(main).toContainText("reached", { timeout: 30_000 });
    const { tried, reached } = JSON.parse((await main.textContent()) ?? "{}") as {
      tried: string[];
      reached: string[];
    };
    expect(tried.length).toBeGreaterThanOrEqual(26);
    expect(reached).toEqual([]);
    expect(trap.heard).toEqual([]);
    expect(page.url()).toBe(`${origin()}/work/files#file=a.html`);
    expect(forgive(complaints).length).toBeGreaterThan(5);
    // The rest are the failures of the program itself, one for each thing that it could not reach.
    complaints.length = 0;
  });

  test("keeps the frame where it is when it wants to become another page", async ({
    page,
    complaints,
  }) => {
    let target = "";
    await page.route("**/api/v1/files/preview/*", async (route) => {
      const answer = await route.fetch();
      const begin = `<script nonce="$1">location.href = ${JSON.stringify(target)}</script>`;
      const body = (await answer.text()).replace(OURS, `${begin}\n</body>`);
      await route.fulfill({ response: answer, body });
    });
    await signIn(page, origin(), await web.anotherCode());
    for (target of [`${trap.url}/away`, `${origin()}/`, `${origin()}/api/v1/runs`]) {
      write("a.html", `<p>${target}</p>`);
      await page.goto(origin());
      await page.goto(`${origin()}/work/files#file=a.html`);
      await expect(page.locator("iframe")).toBeVisible();
      await aWhile(page);
      expect(trap.heard).toEqual([]);
      // Nothing of the person stands in the frame, whatever the browser shows there instead.
      const inside = page.frameLocator("iframe").locator("body");
      await expect(inside).not.toContainText(/run_id|Sign in|Files/);
    }
    forgive(complaints);
  });
});

test.describe("what a person sees", () => {
  test("a text with marks, its tables, its tasks and its diagram, in the colors of the page", async ({
    page,
    context,
  }) => {
    await prefers(context, { theme: "light", language: "el" });
    write(
      "plan.md",
      [
        "# Σχέδιο\n\nΈνα **κείμενο** με [σύνδεσμο](https://example.com/a).\n",
        "| Βήμα | Ποιος |\n|---|---|\n| ένα | Α |\n",
        "- [x] έτοιμο\n- [ ] όχι ακόμα\n",
        "```mermaid\nflowchart LR\n  Α[Αρχή] --> Τ[Τέλος]\n```\n",
        "```mermaid\nαυτό δεν είναι διάγραμμα\n```\n",
        "![Μια εικόνα](https://example.com/i.png)\n",
      ].join("\n"),
    );
    await signIn(page, origin(), await web.anotherCode());
    const frame = await opens(page, "plan.md");
    await expect(frame.getByRole("heading", { name: "Σχέδιο" })).toBeVisible();
    await expect(frame.getByRole("table")).toContainText("Ποιος");
    await expect(frame.getByRole("checkbox", { name: "Έγινε", exact: true })).toBeChecked();
    await expect(frame.getByRole("checkbox", { name: "Δεν έγινε" })).not.toBeChecked();
    await expect(frame.getByText("σύνδεσμο (https://example.com/a)")).toBeVisible();
    await expect(frame.locator("svg").getByText("Τέλος")).toBeVisible();
    // Every drawing has its text, and a wrong one is only its text.
    await frame.getByText("Το κείμενο του διαγράμματος").click();
    await expect(frame.getByText("flowchart LR")).toBeVisible();
    await expect(frame.getByText(/^Το διάγραμμα δεν μπορεί να σχεδιαστεί/)).toBeVisible();
    await expect(frame.getByText("αυτό δεν είναι διάγραμμα", { exact: true })).toBeVisible();
    await expect(frame.getByText(/Η εικόνα δεν φορτώθηκε · Μια εικόνα/)).toBeVisible();
    const color = await frame
      .locator("html")
      .evaluate((one) => getComputedStyle(one).backgroundColor);
    expect(color).toBe("rgb(247, 245, 240)");
    await picture(page, "preview-markdown-light-el");
    await isAccessible(page);
  });

  test("the picture that a run has kept of a web page, under the words of its call and of no other", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    const { system } = stage.shop.at;
    const keep = async (bytes: Buffer): Promise<string> => {
      const kept = await system.call("store.put_blob", {
        ...{ project_id: "demo", retention_class: "session", data_hex: bytes.toString("hex") },
      });
      return `evidence://${kept.sha256}`;
    };
    const worker = await Lab.in(stage.shop.at).run("run-with-pictures");
    /** A call as the record has it: its answer is a message, and the words stand inside of it. */
    const call = async (at: number, tool: string, summary: string, piece: object) => {
      const text = `What a page of the internet says.\n${JSON.stringify(piece)}\nThe end.`;
      const message = { role: "tool", content: [{ type: "text", text }] };
      const payload = { turn: 1, call: at, tool };
      await worker.event({ event_type: "tool_start", payload: { ...payload, summary } });
      const answer = await keep(Buffer.from(JSON.stringify(message)));
      const result = { ...payload, ok: true, message: [answer] };
      await worker.event({ event_type: "tool_result", payload: result });
    };
    const point = await keep(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    await call(1, "browser", "browser: read the page", { text: `{"picture":"${point}"}` });
    await call(2, "bash", "bash: says the same", { picture: point });
    await call(3, "browser", "browser: take a picture", {
      url: "https://a.example/",
      picture: point,
    });
    await signIn(page, `${origin()}/runs/run-with-pictures`, await web.anotherCode());
    for (const name of ["read the page", "says the same"]) {
      await page.getByRole("button", { name: new RegExp(`${name}$`) }).click();
      await expect(page.getByRole("region", { name: new RegExp(`${name}$`) })).toContainText(point);
    }
    await expect(page.locator("iframe")).toHaveCount(0);
    await page.getByRole("button", { name: /take a picture$/ }).click();
    const frame = page.frameLocator("iframe");
    await expect(frame.getByRole("img", { name: /^Μια ιστοσελίδα όπως την είδε/ })).toBeVisible();
    await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
    await isAccessible(page);
    await worker.ends();
    worker.leaves();
  });

  test("a page without its scripts, and a page that is nothing without them", async ({ page }) => {
    write(
      "page.html",
      "<!doctype html><html><head><title>x</title><style>h1{color:rgb(1,2,3)}</style></head><body><h1>Hello</h1></body></html>",
    );
    write("app.html", '<div id="root"></div><script>document.write("built")</script>');
    await signIn(page, origin(), await web.anotherCode());
    const frame = await opens(page, "page.html");
    const heading = frame.getByRole("heading", { name: "Hello" });
    expect(await heading.evaluate((one) => getComputedStyle(one).color)).toBe("rgb(1, 2, 3)");
    const empty = await opens(page, "app.html");
    await expect(empty.getByRole("note")).toContainText(
      "Nothing can be seen here without its scripts",
    );
    await expect(empty.getByText('<div id="root"></div>')).toBeVisible();
  });

  test("the text instead of the preview, when they want it and when it is too long", async ({
    page,
  }) => {
    write("a.html", "<p>one</p>\n<p>two</p>\n");
    write("long.md", `${"ω".repeat(200_001)}\n`);
    await signIn(page, origin(), await web.anotherCode());
    await opens(page, "a.html");
    await page.getByRole("button", { name: "Show as text" }).click();
    await expect(page.getByRole("region", { name: "Text of a.html" })).toContainText("<p>two</p>");
    await page.goto(`${origin()}/work/files#file=long.md`);
    await expect(page.getByText("This text is too long for a preview")).toBeVisible();
    await expect(page.locator("iframe")).toHaveCount(0);
  });
});
