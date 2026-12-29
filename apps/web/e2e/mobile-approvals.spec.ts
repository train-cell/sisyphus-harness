/**
 * How a phone reads and answers the questions of its owner (plan H13, H15 "Mobile"): a swipe answers nothing, what cannot be read whole takes
 * no yes, a phone that only reads is told so, and a phone whose owner takes the right back loses its buttons. The kernel is real.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import type { OpenApprovals, Question } from "../../../packages/bff/src/wire.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers, dataOf, Browser as Signed } from "../../../packages/bff/test/support/web.ts";
import { proposeJob } from "../../../packages/gateways/test/whatsapp/cards.ts";
import { expect, fitsIn, isAccessible, picture, prefers, test } from "./support/pages.ts";
import { phoneIn, smallControls, TRUSTING } from "./support/phone.ts";

const SECRET = "kept-only-by-the-kernel-4471";
const IN_TIME = { timeout: 15_000 };

/** Every change that the page sends, by its path. */
function changesOf(phone: Page): string[] {
  const sent: string[] = [];
  phone.on("request", (request) => {
    if (request.method() !== "GET") sent.push(new URL(request.url()).pathname);
  });
  return sent;
}

/** A finger that goes from one place to another, as the browser of a phone feels it. */
async function swipe(
  phone: Page,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> {
  const session = await phone.context().newCDPSession(phone);
  const at = (step: number) => ({
    x: from[0] + ((to[0] - from[0]) * step) / 5,
    y: from[1] + ((to[1] - from[1]) * step) / 5,
  });
  await session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0)] });
  for (let step = 1; step <= 5; step += 1)
    await session.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(step)] });
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await session.detach();
}

test.describe("the questions on a phone", () => {
  test.use({
    ...TRUSTING,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  let lab: Lab;
  let server: WebServer;
  let studio: Signed;

  test.beforeAll(async () => {
    lab = await Lab.open();
    const { cert, key } = testCertificate();
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
    studio = await Signed.signIn(server);
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  const open = async (context: BrowserContext, name: string, acting = true): Promise<Page> => {
    await prefers(context, { language: "en" });
    return phoneIn(context, server, name, acting);
  };
  const ask = async (runId: string, command: string): Promise<Question> => {
    await lab.run(runId);
    return lab.question(runId, command);
  };
  const cardOf = (phone: Page, { summary }: Question) =>
    phone.locator(".card").filter({ hasText: summary });
  /** The owner answers at the computer, so the next test begins with an empty list. */
  const deny = (question: Question) =>
    studio.change("POST", `/approvals/${question.approval_id}/deny`, {
      command_id: `owner-${question.run_id}`,
      expected_revision: question.decision_revision,
      payload_sha256: question.payload_sha256,
    });
  const isOpen = async (question: Question): Promise<boolean> =>
    dataOf<OpenApprovals>(await studio.get("/approvals")).questions.some(
      (one) => one.approval_id === question.approval_id,
    );

  test("a swipe opens the details of a question and answers nothing, and a finger that scrolls opens nothing", async ({
    context,
  }) => {
    const phone = await open(context, "Swiping phone");
    const question = await ask("run-swipe", "touch swiped-note.txt");
    const card = cardOf(phone, question);
    await expect(card).toBeVisible(IN_TIME);
    const sent = changesOf(phone);
    /** Where a finger begins and ends on the card, as the card lies now. */
    const across = async () => {
      await card.scrollIntoViewIfNeeded();
      const box = await card.boundingBox();
      if (box === null) throw new Error("the card is drawn");
      return { left: box.x + 30, right: box.x + box.width - 30, middle: box.y + box.height / 2 };
    };
    // Down the page, hardly to the side or as crooked as a thumb goes: that is scrolling, and it opens nothing.
    for (const aside of [20, 90]) {
      const { right, middle } = await across();
      await swipe(phone, [right, middle], [right - aside, middle - 90]);
      await expect(phone.getByRole("button", { name: "Back to the list" })).toHaveCount(0);
    }
    // To either side: the details open, with the buttons still to be pressed.
    for (const isToLeft of [true, false]) {
      const { left, right, middle } = await across();
      const [from, to] = isToLeft ? [right, left] : [left, right];
      await swipe(phone, [from, middle], [to, middle + 5]);
      await expect(phone.getByRole("heading", { name: question.summary })).toBeFocused();
      await expect(phone.getByText("Approve this? The run goes on with it.")).toHaveCount(0);
      // The same finger once more, over the open question and its buttons: nothing is answered and nothing is asked.
      await swipe(phone, [from, middle], [to, middle + 5]);
      await expect(phone.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
      await expect(phone.getByText("Approve this? The run goes on with it.")).toHaveCount(0);
      await phone.getByRole("button", { name: "Back to the list" }).click();
      await expect(phone.getByRole("heading", { name: "Waiting for you" })).toBeFocused();
      await expect(card).toBeVisible();
    }
    expect(sent).toEqual([]);
    expect(await isOpen(question)).toBe(true);
    await deny(question);
    await phone.close();
  });

  test("a question shows its command, its folder, what it may change, its rights and its end, and the second press names what happens", async ({
    context,
  }) => {
    const phone = await open(context, "Evidence phone");
    const question = await ask("run-evidence", "npm run build -- --mode slow");
    await cardOf(phone, question).getByRole("button", { name: "Open details" }).click(IN_TIME);
    await expect(phone.locator("pre.command")).toHaveText("npm run build -- --mode slow");
    // An open question has the screen for itself, so its buttons are not pushed away by what stands above the list.
    await expect(phone.getByRole("region", { name: "How things stand" })).toHaveCount(0);
    const answer = (label: string) =>
      phone.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");
    await expect(answer("Where")).toContainText("demo");
    await expect(answer("May change")).not.toBeEmpty();
    await expect(answer("Asks for")).toContainText("to run a program in the sandbox");
    await expect(answer("Its code")).toHaveText(question.short_code);
    const until = await answer("Expires").locator("time").getAttribute("datetime");
    expect(until).toBe(question.expires_at_utc);
    // What the yes covers is there to the letter, with the digest-bound contract that the kernel keeps.
    await phone.getByText("Everything that a yes covers").click();
    // The long paths and digests of the record break: the page is never wider than the phone.
    await fitsIn(phone);
    const exact = JSON.parse(await phone.locator("pre.exact").innerText());
    expect(JSON.stringify(exact)).toContain("npm run build -- --mode slow");
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    const sure = phone.getByRole("group", { name: "Approve" });
    await expect(sure).toBeFocused();
    await expect(sure).toContainText("This runs once on your computer:");
    await expect(sure).toContainText("npm run build -- --mode slow");
    // The buttons of the second press are on the screen, above the tabs, without any scrolling.
    const yes = await phone.getByRole("button", { name: "Yes, approve" }).boundingBox();
    const tabs = await phone.locator("nav.tabs").boundingBox();
    expect(yes?.y ?? 0).toBeGreaterThan(0);
    expect((yes?.y ?? 844) + (yes?.height ?? 0)).toBeLessThanOrEqual(tabs?.y ?? 0);
    expect(await smallControls(phone)).toEqual([]);
    await isAccessible(phone);
    // Not yet: the question is as it was, and nothing was sent.
    await phone.getByRole("button", { name: "Cancel" }).click();
    await expect(phone.getByRole("button", { name: "Approve", exact: true })).toBeVisible();
    expect(await isOpen(question)).toBe(true);
    await deny(question);
    await phone.close();
  });

  test("questions that came together are answered one by one, and each says that the run waits for all", async ({
    context,
  }) => {
    const phone = await open(context, "Patient phone");
    const first = await ask("run-several", "touch several-1.txt");
    const second = await lab.question("run-several", "touch several-2.txt");
    const words = "2 like this wait together. The run goes on when each of them has an answer.";
    for (const question of [first, second])
      await expect(cardOf(phone, question)).toContainText(words, IN_TIME);
    await cardOf(phone, first).getByRole("button", { name: "Open details" }).click();
    await expect(phone.getByText(words)).toBeVisible();
    await fitsIn(phone);
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    await expect(cardOf(phone, first)).toHaveCount(0, IN_TIME);
    await expect(cardOf(phone, second)).toBeVisible();
    await expect(cardOf(phone, second)).not.toContainText("wait together");
    expect([await isOpen(first), await isOpen(second)]).toEqual([false, true]);
    await deny(second);
    await phone.close();
  });

  test("a question that is too long for the phone has no button and says that it is read at the computer", async ({
    context,
  }) => {
    const phone = await open(context, "Long question phone");
    const question = await ask("run-long", `touch ${"a-long-name-".repeat(400)}`);
    await phone.getByRole("button", { name: "Open details" }).click(IN_TIME);
    await expect(phone.getByText("The details are too long to read on this phone.")).toBeVisible();
    await expect(phone.locator("pre.exact")).toHaveCount(0);
    await expect(phone.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    await expect(phone.getByRole("button", { name: "Deny", exact: true })).toHaveCount(0);
    await deny(question);
    await phone.close();
  });

  test("a change of files is read whole and allowed, and one that is too long only refused", async ({
    context,
  }) => {
    const phone = await open(context, "File phone");
    await lab.run("run-files");
    const short = await lab.fileQuestion("run-files", { "νέο.txt": "καλή\nμέρα\n" });
    await expect(phone.locator(".card", { hasText: "Change: νέο.txt" })).toBeVisible(IN_TIME);
    await phone.getByRole("button", { name: "Open details" }).click();
    await expect(phone.getByText("A change of files of the project")).toBeVisible();
    await expect(phone.getByRole("region", { name: "νέο.txt", exact: true })).toContainText(
      "+ καλή\n+ μέρα",
    );
    await fitsIn(phone);
    await picture(phone, "file-question-phone");
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    const sure = phone.getByRole("group", { name: "Approve" });
    await expect(sure).toContainText("These files are changed once, exactly as you have read:");
    await expect(sure).toContainText("νέο.txt");
    await isAccessible(phone);
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible(IN_TIME);
    expect(await isOpen(short)).toBe(false);

    await lab.run("run-files-long");
    const long = await lab.fileQuestion("run-files-long", { "long.txt": "x\n".repeat(401) });
    await phone.getByRole("button", { name: "Open details" }).click(IN_TIME);
    await expect(phone.getByText("The change is too long to read on this phone.")).toBeVisible();
    await expect(phone.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    await phone.getByRole("button", { name: "Deny", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, deny" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible(IN_TIME);
    expect(await isOpen(long)).toBe(false);
    await phone.close();
  });

  test("a job that works can be refused on the phone, and its yes is given at the computer. A reminder takes both", async ({
    context,
  }) => {
    const phone = await open(context, "Job phone");
    // Each question is about a job of its own: the first one works, and the second one only sends a text.
    await proposeJob(lab.at, "task");
    await phone.getByRole("button", { name: "Open details" }).click(IN_TIME);
    await expect(phone.getByText("so you say yes to it on the computer.")).toBeVisible();
    // It is no tool that runs once, and the whole text of the job is there, not only its beginning.
    await expect(phone.getByText("A job that runs by itself")).toBeVisible();
    await expect(phone.locator("pre.job")).toHaveText("Πες μου τι άλλαξε");
    await expect(phone.locator("dl")).toContainText(
      "to save a job, to read files (every file of the project)",
    );
    await expect(phone.locator("main")).not.toContainText("cron_proposal");
    await expect(phone.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    await phone.getByRole("button", { name: "Deny", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, deny" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible(IN_TIME);
    await proposeJob(lab.at, "remind");
    await phone.getByRole("button", { name: "Open details" }).click(IN_TIME);
    await expect(phone.getByText("so you say yes to it on the computer.")).toHaveCount(0);
    await expect(phone.locator("pre.job")).toHaveText("Πάρε το φάρμακο");
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(phone.getByText("Save this job? It runs by itself at its times.")).toBeVisible();
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible(IN_TIME);
    await phone.close();
  });

  test("a question in which a secret is hidden has no yes on the phone, and names no secret", async ({
    context,
  }) => {
    const phone = await open(context, "Secret question phone");
    // The kernel writes down no command with a stored secret in it. Here the owner stores the same words after the run has asked.
    const question = await ask("run-hidden", `touch note-${SECRET}.txt`);
    await lab.at.owner.call("trust.secret_set", { name: "probe", value: SECRET });
    await phone.getByRole("button", { name: "Open details" }).click(IN_TIME);
    await expect(phone.getByText("A secret is hidden in this question")).toBeVisible();
    await expect(phone.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    expect(await phone.evaluate(() => document.documentElement.outerHTML)).not.toContain(SECRET);
    await deny(question);
    await phone.close();
  });

  test("a phone that only reads is told how many questions wait at the computer, and has no word of them and no button", async ({
    context,
  }) => {
    const reader = await open(context, "Reading phone", false);
    await expect(reader.getByText("This phone only reads. No question waits.")).toBeVisible(
      IN_TIME,
    );
    const question = await ask("run-reader", "touch readers-note.txt");
    await expect(
      reader.getByText("This phone only reads. 1 question waits: answer it on the computer."),
    ).toBeVisible(IN_TIME);
    await expect(reader.getByText(/readers-note/)).toHaveCount(0);
    await expect(reader.getByRole("button", { name: "Open details" })).toHaveCount(0);
    await isAccessible(reader);
    await deny(question);
    await reader.close();
  });

  test("a question that only the computer answers is counted on a phone that may answer, and not shown", async ({
    context,
  }) => {
    const phone = await open(context, "Counting phone");
    const push = await ask("run-push", "git push origin main");
    await expect(
      phone.getByText("1 more question can be answered on the computer only."),
    ).toBeVisible(IN_TIME);
    await expect(phone.getByText(/git push/)).toHaveCount(0);
    await deny(push);
    await phone.close();
  });

  test("an owner who takes the right to answer back takes the open question from the phone, and the chat has no field any more", async ({
    context,
  }) => {
    const phone = await open(context, "Demoted phone");
    const question = await ask("run-demoted", "touch demoted-note.txt");
    await cardOf(phone, question).getByRole("button", { name: "Open details" }).click(IN_TIME);
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    const { devices } = await studio.read<{ devices: { device_id: string; name: string }[] }>(
      "/devices",
    );
    const mine = devices.find((one) => one.name === "Demoted phone");
    if (mine === undefined) throw new Error("the phone is in the list");
    await lab.at.owner.call("trust.device_pair", {
      device_id: mine.device_id,
      acts_for_owner: false,
    });
    await expect(phone.getByText("This phone only reads. 1 question waits")).toBeVisible(IN_TIME);
    await expect(phone.getByRole("button", { name: "Yes, approve" })).toHaveCount(0);
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("This phone only reads, so it sends no message")).toBeVisible(
      IN_TIME,
    );
    await expect(phone.getByRole("textbox")).toHaveCount(0);
    expect(await isOpen(question)).toBe(true);
    await deny(question);
    await phone.close();
  });

  test("without a line no button of a question works, and the page says why", async ({
    context,
  }) => {
    const phone = await open(context, "Pocket phone");
    const question = await ask("run-pocket", "touch pocket-note.txt");
    await cardOf(phone, question).getByRole("button", { name: "Open details" }).click(IN_TIME);
    const sent = changesOf(phone);
    await context.setOffline(true);
    await expect(phone.getByText("Answering waits until the line is back.")).toBeVisible(IN_TIME);
    const approve = phone.getByRole("button", { name: "Approve", exact: true });
    await expect(approve).toBeDisabled();
    await expect(phone.getByRole("button", { name: "Deny", exact: true })).toBeDisabled();
    // The line comes back: the question is read again, and nothing was kept to be sent.
    await context.setOffline(false);
    await expect(approve).toBeEnabled(IN_TIME);
    expect(sent).toEqual([]);
    expect(await isOpen(question)).toBe(true);
    await deny(question);
    await phone.close();
  });

  test("two phones and one question: the second yes hears that it was answered, and the run hears one answer", async ({
    context,
    browser,
  }) => {
    // Two browsers, because a browser has one cookie for the server, as a phone has.
    const elsewhere = await browser.newContext({
      ...TRUSTING,
      viewport: { width: 390, height: 844 },
    });
    const [first, second] = [
      await open(context, "First phone"),
      await open(elsewhere, "Second phone"),
    ];
    const question = await ask("run-two-phones", "touch two-phones.txt");
    for (const phone of [first, second]) {
      await cardOf(phone, question).getByRole("button", { name: "Open details" }).click(IN_TIME);
      await phone.getByRole("button", { name: "Approve", exact: true }).click();
    }
    // The second phone does not hear of the first answer before its own press: its looks are held back until then.
    const pressed = second.getByRole("button", { name: "Sending" });
    await second.route("**/api/v1/approvals", async (route) => {
      if ((await pressed.count()) > 0) await route.continue();
    });
    await first.getByRole("button", { name: "Yes, approve" }).click();
    await expect(first.getByText("Your answer was sent.")).toBeVisible();
    const sent = changesOf(second);
    await second.getByRole("button", { name: "Yes, approve" }).click();
    await expect(
      second.getByRole("status").filter({ hasText: "changed or was answered somewhere else" }),
    ).toBeVisible();
    expect(sent).toEqual([]);
    await second.unrouteAll({ behavior: "ignoreErrors" });
    await first.close();
    await elsewhere.close();
  });

  test("a phone whose clock is wrong by two days still answers, because the computer says what is too late", async ({
    context,
  }) => {
    await context.clock.install({ time: new Date(Date.now() + 2 * 86_400_000) });
    const phone = await open(context, "Wrong clock phone");
    const question = await ask("run-clock", "touch clock-note.txt");
    await cardOf(phone, question).getByRole("button", { name: "Open details" }).click(IN_TIME);
    await phone.getByRole("button", { name: "Deny", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, deny" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible();
    expect(await isOpen(question)).toBe(false);
    await phone.close();
  });
});
