/**
 * Whole tasks on a phone (plan §14, H13, H15 "Mobile"): what proves the last result and what it has changed, and a message from the phone that
 * begins a run, asks its person there, and goes on with the answer. Everything is real but the model, which is a recorded one: the kernel,
 * the program that works on the run, the files, and the page with everything that the command `web` gives it.
 */
import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { killedAtWork } from "../../../packages/cli/test/support/cut-off.ts";
import { type PageInside, pageInside } from "../../../packages/cli/test/support/page-inside.ts";
import { bash, Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { closeReplays, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, test } from "./support/pages.ts";
import { phoneIn, smallControls, TRUSTING } from "./support/phone.ts";
import { Stage } from "./support/stage.ts";

const LONG = { timeout: 60_000 };

test.describe("a task on the phone", () => {
  // Each test goes on where the one before has left the conversation.
  test.describe.configure({ mode: "serial" });
  test.use({ ...TRUSTING, viewport: { width: 390, height: 844 } });

  let shop: Workshop;
  let stage: Stage;
  let page: PageInside;

  /** A run that the terminal has begun, once it has ended well. */
  async function done(goal: string, ...words: readonly string[]): Promise<string> {
    const run_id = await stage.begins(goal, ...words);
    await expect
      .poll(async () => (await shop.at.system.call("run.get", { run_id })).state, LONG)
      .toBe("succeeded");
    return run_id;
  }
  test.beforeAll(async () => {
    shop = await Workshop.open();
    stage = Stage.in(shop);
    await shop.scene([
      bash("printf 'δύο\\n' >> a.txt", "c1"),
      says(text("I have added the second line.")),
    ]);
    await done("Add a second line", "--mode", "accept-edits", "--check", "grep δύο a.txt");
    page = await pageInside(shop, { page: await readPage(PAGE_FOLDER) });
  });
  test.afterAll(async () => {
    await page.close();
    await closeReplays();
    await shop.close();
  });
  const answer = (phone: Page, question: string) =>
    phone
      .getByRole("region", { name: "How things stand" })
      .locator("dt", { hasText: question })
      .locator("xpath=following-sibling::dd[1]");

  test("the first screen says which check proves the last result, and the chat shows every line that the run has changed", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, page.server, "Proof phone", false);
    // The project has the name that a person has given it, and not the ID of the kernel.
    await expect(answer(phone, "Project and branch")).toHaveText("έργο 1 · main");
    await expect(answer(phone, "What it does or waits for")).toHaveText("done");
    await expect(answer(phone, "What proves the last result")).toHaveText("Its check has passed.");

    await phone.getByRole("button", { name: "Chat" }).click();
    // The conversation has what the person asked, and then what the run did and said.
    await expect(phone.locator("li.turn.mine")).toContainText("Add a second line");
    await expect(phone.getByText("I have added the second line.")).toBeVisible();
    await expect(phone.getByText("Its check has passed.")).toBeVisible();
    // The step of the run has a small label with its end, and not the whole of what the tool said.
    await expect(phone.locator("li.turn.help").filter({ hasText: "bash" })).toContainText("done");
    await expect(phone.getByRole("button", { name: /^Conversation/ })).toContainText(
      "έργο 1 · main",
    );
    await expect(phone.getByText(/^Check .+: passed$/)).toBeVisible();
    const open = phone.getByRole("button", { name: "Show the changes" });
    await open.click();
    const sheet = phone.getByRole("dialog", { name: "The changes" });
    await expect(sheet.getByRole("heading", { name: /a\.txt/ })).toContainText("changed · +1 −0");
    await expect(sheet.locator(".added")).toHaveText(["+δύο\n"]);
    const size = phone.viewportSize() ?? { width: 0, height: 0 };
    expect(await sheet.boundingBox()).toEqual({ x: 0, y: 0, ...size });
    expect(await smallControls(phone)).toEqual([]);
    await fitsIn(phone);
    await isAccessible(phone);
    await phone.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
    await expect(open).toBeFocused();
    await phone.close();
  });

  test("a conversation has the name that its person gave it, in the line and in the list, and the phone changes none", async ({
    context,
  }) => {
    const [kept] = (await shop.at.system.call("ledger.session_list", { limit: 1 })).sessions;
    const id = kept?.session_id ?? "";
    const given = await shop.cli(["sessions", "name", id, "Δεύτερη", "γραμμή"]);
    expect(given.exit, given.screen).toBe(0);
    const phone = await phoneIn(context, page.server, "Name phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    const line = phone.getByRole("button", { name: /Δεύτερη γραμμή · έργο 1 · main/ });
    await expect(line.first()).toBeVisible();
    await line.first().click();
    await expect(line).toHaveCount(2);
    await fitsIn(phone);
    await isAccessible(phone);
    await picture(phone, "name-phone");
    expect((await shop.cli(["sessions", "name", id, "--remove"])).exit).toBe(0);
  });

  test("a message begins one run in the same conversation, its question is answered on the phone, and the run goes on with the answer", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    // A conversation that asks before each change, begun in the terminal.
    await shop.modelSays([says(text("This is the first answer."))]);
    await done("Say hello", "--mode", "ask");
    await shop.modelSays([
      bash("printf 'τρία\\n' >> a.txt", "c2"),
      says(text("The third line is there.")),
    ]);
    const listed = async () => (await shop.at.system.call("run.list", { limit: 50 })).runs;
    const before = await listed();
    const phone = await phoneIn(context, page.server, "Working phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await phone.getByLabel("Message").fill("Add a third line, please.");
    await phone.getByRole("button", { name: "Send", exact: true }).dblclick();
    await expect(
      phone.getByText("Your message was sent. The run starts on the computer."),
    ).toBeVisible(LONG);
    await expect(phone.getByText("Add a third line, please.")).toBeVisible(LONG);
    const [mine, ...others] = (await listed()).filter(
      ({ run_id }) => !before.some((one) => one.run_id === run_id),
    );
    // One run, in the conversation that stood on the phone, with its project and its mode: the message names none of them.
    expect(others).toEqual([]);
    expect(mine?.session_id).toBe(before[0]?.session_id);
    expect(mine?.project_id).toBe(before[0]?.project_id);

    // In this mode the run asks before a command. The first press is about this command, and the file is as it was until the second one.
    await phone.getByRole("button", { name: "Approvals" }).click();
    await phone.getByRole("button", { name: "Open details" }).click(LONG);
    await expect(phone.locator("pre.command")).toContainText("printf 'τρία\\n' >> a.txt");
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).not.toContain("τρία");
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible();
    await expect(answer(phone, "What it does or waits for")).toHaveText("done", LONG);
    expect(readFileSync(shop.inProject("a.txt"), "utf8")).toContain("τρία");
    // Nobody has checked this one: the page says so, and claims no proof.
    await expect(answer(phone, "What proves the last result")).toHaveText(
      "No program has checked it, so look at it yourself.",
    );

    // The whole conversation stands there, the older run first.
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("The third line is there.")).toBeVisible(LONG);
    const shown = await phone.locator("main").evaluate((main) => main.textContent);
    expect(shown.indexOf("This is the first answer.")).toBeLessThan(
      shown.indexOf("Add a third line, please."),
    );
    expect(shown.indexOf("Add a third line, please.")).toBeLessThan(
      shown.indexOf("The third line is there."),
    );
    // What only the person can decide is said to them, and is no check with a name of the program that "did not run".
    await expect(phone.getByText("Whether it is right, only you can say")).toHaveCount(2);
    await expect(phone.getByText(/^Check person/)).toHaveCount(0);
    await phone.close();
  });

  test("a run that the terminal begins in the same conversation comes to the phone that is open", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, page.server, "Watching phone", false);
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("The third line is there.")).toBeVisible(LONG);
    await shop.modelSays([says(text("The terminal has asked, and here is the answer."))]);
    const [newest] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    await done("Say something from the terminal", "--session", newest?.session_id ?? "");
    await expect(phone.getByText("The terminal has asked, and here is the answer.")).toBeVisible(
      LONG,
    );
    await phone.close();
  });

  test("a run whose program was killed at the computer does not work any more, and the phone says so", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, page.server, "Knowing phone", false);
    const [newest] = (await shop.at.system.call("run.list", { limit: 1 })).runs;
    const doing = answer(phone, "What it does or waits for");
    await killedAtWork(
      shop,
      "Think for a very long time",
      () => expect(doing).toHaveText("works", LONG),
      ["--session", newest?.session_id ?? ""],
    );
    await expect(doing).toHaveText(
      "its program has ended without a word: go on with it at the computer",
      LONG,
    );
    await phone.close();
  });
});
