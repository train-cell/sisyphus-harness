/**
 * The phone's page under /m, and the Devices page of the Studio that pairs it (plan Appendix C, H13, H15). The kernel is real, the home-network
 * listener is real and listens on 127.0.0.1 with a certificate that the test makes, and the browser is a real Chromium. The browser takes
 * that certificate for a trusted one because the test says so (`TRUSTING`); the phone that does not trust it is in `mobile-trust.spec.ts`.
 */

import { BRAND } from "@harness/protocol";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import { CSRF_HEADER, type OpenApprovals } from "../../../packages/bff/src/wire.ts";
import { type TestCertificate, testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import {
  ALL,
  closeServers,
  dataOf,
  Browser as Signed,
} from "../../../packages/bff/test/support/web.ts";
import { expect, fitsIn, isAccessible, prefers, signIn, test } from "./support/pages.ts";
import { homeOf, pairPhone, smallControls, TRUSTING, wordsFor } from "./support/phone.ts";

const project = { id: "demo", name: "demo", branch: async () => "main" };
/** Every run that the terminal was asked to begin, by its session. The tests count them. */
const begun: string[] = [];
// stands in: the terminal that continues a session. It answers that the run began, as the terminal would.
const continueRun = async (wish: { readonly session_id: string; readonly goal: string }) => {
  begun.push(wish.session_id);
  return { run_id: `run-continued-${wish.session_id}`, session_id: wish.session_id };
};

test.describe("the phone, and the Devices page that pairs it", () => {
  // The steps build on each other: the words are made, typed, and the device is listed and withdrawn.
  test.describe.configure({ mode: "serial" });
  test.use(TRUSTING);

  let lab: Lab;
  let server: WebServer;
  let certificate: TestCertificate;
  let words = "";

  test.beforeAll(async () => {
    lab = await Lab.open();
    certificate = testCertificate();
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      // stands in: the project that the sessions belong to, and the terminal that continues a session, which lives outside this server.
      ports: { ...lab.ports, project, continueRun },
      home: { address: "127.0.0.1", port: 0, cert: certificate.cert, key: certificate.key },
    });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  test("without the home-network address, the Devices page says how to start it, with the real options", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const local = await lab.serve({ page: await readPage(PAGE_FOLDER) });
    await signIn(page, `${local.origin}/settings/devices`, local.code(ALL));
    await expect(
      page.getByText("To pair a phone, this server needs an address on your home network."),
    ).toBeVisible();
    await expect(page.getByText(/web --home-lan ADDR --cert FILE --key FILE/)).toBeVisible();
    // The server's own English reason is for the API, not for this page.
    await expect(page.getByText("has no address there")).toHaveCount(0);
    await isAccessible(page);
  });

  test("the Devices page makes four words that a phone types", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${server.origin}/settings/devices`, server.code(ALL));
    await expect(page.getByRole("heading", { level: 1, name: "Devices" })).toBeVisible();
    await expect(page.getByText("No device is paired with this computer.")).toBeVisible();
    await page.getByRole("button", { name: "Make the words" }).click();
    const shown = page.locator("code");
    await expect(shown).toBeVisible();
    words = (await shown.innerText()).trim();
    expect(words.split(/\s+/)).toHaveLength(4);
    await expect(
      page.getByText("Type these words in the phone. They are shown once."),
    ).toBeVisible();
    await expect(page.getByText(/They count until/)).toBeVisible();
    // The phone may not answer for the owner unless the owner says so: the choice is off, and says what that means.
    await expect(page.getByText("Let it answer for me")).toBeVisible();
    await expect(
      page.getByText(
        "Off: the phone only reads. It cannot answer questions unless you turn this on.",
      ),
    ).toBeVisible();
    await isAccessible(page);
  });

  test("a phone types the words, and loads nothing of the Studio", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (request) => asked.push(new URL(request.url()).pathname));
    await page.goto(`${homeOf(server)}/m/`);
    await expect(page.getByRole("heading", { name: "Pair this phone" })).toBeVisible();
    await page.getByLabel("The four words").fill(words);
    await page.getByLabel("Name of this phone").fill("Kitchen tablet");
    await page.getByRole("button", { name: "Pair phone" }).click();
    await expect(page.getByText("This phone only reads.")).toBeVisible();
    // Only the phone's own page and the API of the server: no file or address of the Studio.
    const others = asked.filter((path) => !path.startsWith("/m/") && !path.startsWith("/api/v1/"));
    expect(others).toEqual([]);
    expect(asked.filter((path) => path.startsWith("/api/v1/")).length).toBeGreaterThan(0);
    await isAccessible(page);
  });

  test("when a phone has paired, the words go away and the list shows it, without a reload", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await signIn(page, `${server.origin}/settings/devices`, server.code(ALL));
    await page.getByRole("button", { name: "Make the words" }).click();
    const shown = (await page.locator("code").innerText()).trim();
    const phone = await context.newPage();
    await pairPhone(phone, server, shown, "Watched phone");
    await expect(page.locator("code")).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText("Watched phone")).toBeVisible({ timeout: 15_000 });
    await phone.close();
  });

  test("a withdrawn phone sees nothing more within seconds", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, false), "Hall tablet");

    await signIn(page, `${server.origin}/settings/devices`, server.code(ALL));
    const row = page.getByRole("listitem").filter({ hasText: "Hall tablet" });
    await expect(row).toContainText("It only reads");
    await row.getByRole("button", { name: "Withdraw" }).click();
    await page.getByRole("button", { name: "Yes, withdraw it" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Hall tablet is withdrawn." }),
    ).toBeVisible();

    const started = Date.now();
    await expect(
      phone.getByText("This phone is no longer paired. Pair it again to go on."),
    ).toBeVisible({ timeout: 15_000 });
    // The time that the phone needed is written down so the report can say it.
    console.log(`withdrawn phone saw the end after ${Date.now() - started} ms`);
    await expect(phone.getByRole("navigation", { name: "Sections" })).toHaveCount(0);
    await phone.close();
  });

  test("an approval is answered once, after the question is read again", async ({ context }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Desk phone");

    // A push is the owner's alone: the kernel names no phone on it, so the phone never shows it.
    await lab.run("run-phone-push");
    await lab.question("run-phone-push", "git push origin main");
    await lab.run("run-phone-yes");
    const question = await lab.question("run-phone-yes", "touch phone-note.txt");
    await expect(phone.getByText(question.summary)).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByText(/git push origin main/)).toHaveCount(0);

    const seen: { line: string; body: unknown }[] = [];
    phone.on("request", (request) => {
      const line = `${request.method()} ${new URL(request.url()).pathname}`;
      seen.push({ line, body: request.method() === "POST" ? request.postDataJSON() : undefined });
    });
    await phone.getByRole("button", { name: "Open details" }).click();
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(phone.getByText("Approve this? The run goes on with it.")).toBeVisible();
    seen.length = 0;
    // Two presses at once: only the first one may send the answer.
    await phone.getByRole("button", { name: "Yes, approve" }).dblclick();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible();
    const answers = seen.filter(({ line }) => line.endsWith("/approve"));
    expect(answers).toHaveLength(1);
    // The question is read again before the answer goes out, and the answer names what the page has seen.
    const at = seen.indexOf(answers[0] as (typeof seen)[number]);
    expect(seen.slice(0, at).map(({ line }) => line)).toContain("GET /api/v1/approvals");
    expect(answers[0]?.body).toEqual({
      command_id: expect.any(String),
      expected_revision: question.decision_revision,
      payload_sha256: question.payload_sha256,
    });

    const after = dataOf<OpenApprovals>(await (await Signed.signIn(server)).get("/approvals"));
    expect(after.questions.map((one) => one.approval_id)).not.toContain(question.approval_id);
    await phone.close();
  });

  test("an answer whose reply the line lost is not sent again by the phone, and the question is decided after a new read", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Lost phone");
    await lab.run("run-lost-yes");
    const question = await lab.question("run-lost-yes", "touch phone-lost.txt");
    await expect(phone.getByText(question.summary)).toBeVisible({ timeout: 15_000 });

    const sent: string[] = [];
    phone.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/approve"))
        sent.push(request.url());
    });
    // stands in: the line takes the answer to the server and drops its reply, so the phone cannot know the answer arrived.
    await phone.route("**/api/v1/approvals/*/approve", async (route) => {
      await route.fetch();
      await route.abort("failed");
    });
    await phone.getByRole("button", { name: "Open details" }).click();
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    await expect(
      phone.getByText(
        "The answer may or may not have reached the server. Look again before you do anything else.",
      ),
    ).toBeVisible();
    // The phone does not send the answer again by itself: it looks again on its own, and nothing goes out in that time.
    await phone.waitForTimeout(12_000);
    expect(sent).toHaveLength(1);
    await phone.unroute("**/api/v1/approvals/*/approve");
    // A new read shows the question decided, so the list no longer waits for the owner.
    await expect(phone.getByText("Nothing waits for you.")).toBeVisible({ timeout: 15_000 });
    expect(sent).toHaveLength(1);
    await phone.close();
  });

  test("a broken line before a press sends nothing, and the question is read again before a press goes out", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Broken phone");
    await lab.run("run-broken-yes");
    const question = await lab.question("run-broken-yes", "touch phone-broken.txt");
    await expect(phone.getByText(question.summary)).toBeVisible({ timeout: 15_000 });

    const sent: string[] = [];
    phone.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/approve"))
        sent.push(request.url());
    });
    await phone.getByRole("button", { name: "Open details" }).click();
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    // The line breaks with the press: the question cannot be read again, so the press must send nothing. The looks of the page before the
    // press still get their answer, because a page that knows of the break offers no button at all.
    const pressed = phone.getByRole("button", { name: "Sending" });
    await phone.route("**/api/v1/approvals", async (route) => {
      if ((await pressed.count()) > 0) await route.abort("failed");
      else await route.continue();
    });
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    // Nothing went out, and the phone says so: it is no answer of which nobody knows whether it arrived.
    await expect(
      phone.getByText("Nothing was sent: the server did not answer before the press went out."),
    ).toBeVisible();
    await expect(phone.getByText("may or may not have reached the server")).toHaveCount(0);
    expect(sent).toHaveLength(0);
    // The line is back: the question is read again, and only then one press sends the answer. A look of the page can be in the middle of the
    // line above, and a request that nobody holds any more cannot be sent on: so its end is waited for.
    await phone.unrouteAll({ behavior: "wait" });
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, approve" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible();
    expect(sent).toHaveLength(1);
    await phone.close();
  });
  test("the phone fits 320 and 390 pixels, upright and across, with text at 200 percent", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, false), "Shelf phone");
    for (const [width, height] of [
      [320, 640],
      [640, 320],
      [390, 844],
      [844, 390],
    ] as const) {
      await phone.setViewportSize({ width, height });
      await fitsIn(phone);
    }
    await phone.setViewportSize({ width: 320, height: 640 });
    // The root size is set by script, not by a style element: the page's policy allows no inline style, and that stays so.
    await phone.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    await fitsIn(phone);
    await isAccessible(phone);
    const small = await phone.$$eval(
      "button, input, textarea",
      (controls) =>
        controls
          .map((one) => one.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0 && box.height < 44).length,
    );
    expect(small).toBe(0);
    await phone.close();
  });

  test("a slow line shows that the page is waiting, and a broken line says so", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.route("**/api/v1/approvals", async (route) => {
      await new Promise((done) => setTimeout(done, 3_000));
      await route.continue();
    });
    await pairPhone(phone, server, await wordsFor(server, false), "Slow phone");
    await expect(phone.getByRole("status").filter({ hasText: "Loading" })).toBeVisible();
    await expect(phone.getByText("This phone only reads.")).toBeVisible({ timeout: 15_000 });

    await phone.unroute("**/api/v1/approvals");
    await phone.route("**/api/v1/approvals", (route) => route.abort("failed"));
    await expect(
      phone.getByRole("alert").filter({ hasText: "The server does not answer." }),
    ).toBeVisible({
      timeout: 15_000,
    });
    await phone.unroute("**/api/v1/approvals");
    await expect(phone.getByText("This phone only reads.")).toBeVisible({ timeout: 15_000 });
    await phone.close();
  });

  test("a question that changes while the phone asks is not answered, and the phone says why", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Changing phone");
    await lab.run("run-phone-change");
    const question = await lab.question("run-phone-change", "touch phone-change.txt");
    await expect(phone.getByText(question.summary)).toBeVisible({ timeout: 15_000 });

    const sent: string[] = [];
    phone.on("request", (request) => {
      if (request.method() === "POST") sent.push(new URL(request.url()).pathname);
    });
    await phone.getByRole("button", { name: "Open details" }).click();
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(phone.getByText("Approve this? The run goes on with it.")).toBeVisible();
    // The owner answers the same question in another window while the phone is asking.
    const studio = await Signed.signIn(server);
    await studio.change("POST", `/approvals/${question.approval_id}/deny`, {
      command_id: "changing-question-owner",
      expected_revision: question.decision_revision,
      payload_sha256: question.payload_sha256,
    });
    // The next look of the phone brings the change: the confirmation goes away and the page says why.
    await expect(phone.getByRole("button", { name: "Yes, approve" })).toHaveCount(0, {
      timeout: 15_000,
    });
    await expect(
      phone.getByRole("status").filter({ hasText: "changed or was answered somewhere else" }),
    ).toBeVisible();
    expect(sent.filter((path) => path.endsWith("/approve"))).toHaveLength(0);
    await phone.close();
  });

  test("the words of a model reach the phone with their hidden signs named, never as they look", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Named signs phone");
    // A right-to-left mark, a zero-width space and an escape sign: each would change what the person reads, or hide it.
    await lab.run("run-phone-signs");
    const question = await lab.question(
      "run-phone-signs",
      "touch 'phone\u202Enote\u200B\u001B.txt'",
    );
    // The summary line already names them, as the kernel writes them. The details carry the command as it was given.
    await expect(phone.getByRole("button", { name: "Open details" }).first()).toBeVisible({
      timeout: 15_000,
    });
    await phone.getByRole("button", { name: "Open details" }).first().click();
    await expect(phone.locator("pre.exact")).toContainText("⟨U+202E⟩");
    await expect(phone.locator("pre.command")).toContainText("⟨U+202E⟩");
    const shown = await phone.evaluate(() => document.body.textContent ?? "");
    const hidden = ["\u202E", "\u200B", "\u001B"];
    expect(hidden.filter((sign) => shown.includes(sign))).toEqual([]);
    expect(shown).toContain("⟨U+200B⟩");
    // The owner denies it again, so the next tests see the list they expect.
    const studio = await Signed.signIn(server);
    await studio.change("POST", `/approvals/${question.approval_id}/deny`, {
      command_id: "named-signs-clean-up",
      expected_revision: question.decision_revision,
      payload_sha256: question.payload_sha256,
    });
    await phone.close();
  });

  test("the phone says when the line is broken, sends nothing by itself, and reads again when it is back", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, false), "Line phone");
    await expect(phone.getByText("This phone only reads.")).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByText("Connected", { exact: true })).toBeVisible();
    const sent: string[] = [];
    phone.on("request", (request) => {
      if (request.method() !== "GET")
        sent.push(`${request.method()} ${new URL(request.url()).pathname}`);
    });
    // Every read of the server fails from here on: the line is broken.
    await phone.route("**/api/v1/**", (route) => route.abort("failed"));
    const state = phone.locator("header .state");
    await expect(state).toHaveText("The server does not answer. Trying again.", {
      timeout: 20_000,
    });
    // The sign beside the words is another one too: colour alone tells nobody anything.
    const sign = () => state.locator("svg").evaluate((svg) => svg.innerHTML);
    const trying = await sign();
    await expect(
      phone.getByText(
        "No connection. Nothing is sent by itself; reading starts again when the line is back.",
      ),
    ).toBeVisible({ timeout: 25_000 });
    const off = await sign();
    await phone.unroute("**/api/v1/**");
    await expect(phone.getByText("Connected", { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(new Set([trying, off, await sign()]).size).toBe(3);
    await expect(phone.getByText("This phone only reads.")).toBeVisible({ timeout: 15_000 });
    expect(sent).toEqual([]);
    await phone.close();
  });

  test("a server that does not answer keeps a paired phone paired, and the phone tries again", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, false), "Steady phone");
    // The line breaks at the start of the page: the phone still has its token, so it must not ask for the four words again.
    await phone.route("**/api/v1/auth/session", (route) => route.abort("failed"));
    await phone.reload();
    await expect(
      phone.getByRole("alert").filter({ hasText: "The server does not answer." }),
    ).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByLabel("The four words")).toHaveCount(0);
    await phone.unroute("**/api/v1/auth/session");
    await expect(phone.getByRole("navigation", { name: "Sections" })).toBeVisible({
      timeout: 15_000,
    });
    await phone.close();
  });

  test("the chat shows what the run says, as the run says it", async ({ context }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Conversation phone");
    const worker = await lab.run("run-chat-talk");
    await worker.says("The run reads the notes, ", "then it answers.");
    await phone.getByRole("button", { name: "Chat" }).click();
    // The conversation of the session comes from the stream of the session, and it grows while the run goes on.
    await expect(phone.getByText("The run reads the notes, then it answers.")).toBeVisible({
      timeout: 15_000,
    });
    // The session row names the project and the branch of the session.
    await expect(phone.getByRole("button", { name: /demo/ }).first()).toBeVisible();
    await worker.says(" A second answer comes later.");
    await expect(phone.getByText("A second answer comes later.")).toBeVisible({ timeout: 15_000 });
    await phone.close();
  });

  test("the first screen answers four questions: the project and branch, what the agent may do, what it does or waits for, and what proves its result", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const worker = await lab.run("run-first-answers");
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "First screen phone");
    const first = phone.getByRole("region", { name: "How things stand" });
    await expect(first).toBeVisible({ timeout: 15_000 });
    await expect(first).toContainText("demo");
    await expect(first).toContainText("δοκιμή");
    await expect(first).toContainText("asks each time");
    const answer = (question: string) =>
      first.locator("dt", { hasText: question }).locator("xpath=following-sibling::dd[1]");
    // No program works on the runs of this test, so the kernel has taken this one and nothing more.
    await expect(answer("What it does or waits for")).toHaveText("accepted");
    await expect(answer("What proves the last result")).toHaveText(
      "Nothing yet: it has not ended.",
    );
    await expect(first.locator("time")).toHaveCount(1);
    // A question of the run makes it wait for its person. A run that was stopped has no result, and the page claims none
    // (`mobile-run.spec.ts` has the ones that end well).
    const question = await lab.question("run-first-answers", "touch first-answers.txt");
    await expect(answer("What it does or waits for")).toHaveText("waits for your answer", {
      timeout: 15_000,
    });
    const studio = await Signed.signIn(server);
    await studio.change("POST", `/approvals/${question.approval_id}/deny`, {
      command_id: "first-answers-owner",
      expected_revision: question.decision_revision,
      payload_sha256: question.payload_sha256,
    });
    await worker.ends();
    await expect(answer("What it does or waits for")).toHaveText("stopped", {
      timeout: 15_000,
    });
    await expect(answer("What proves the last result")).toHaveText("stopped");
    await phone.close();
  });

  test("the phone can be installed: its manifest names the product, its icons are pictures of the right size, and its worker keeps no answer of the server", async ({
    browser,
  }) => {
    const context = await browser.newContext({ serviceWorkers: "allow" });
    await prefers(context, { language: "en" });
    // The worker needs a secure origin that the browser trusts; the home-network certificate of the test is not one, so this page is
    // opened on this computer's own address, which is a secure origin.
    const phone = await context.newPage();
    await phone.goto(`${server.origin}/m/`);
    await expect(phone.getByLabel("The four words")).toBeVisible();
    const href = await phone.locator('link[rel="manifest"]').getAttribute("href");
    expect(href).not.toBeNull();
    const manifestUrl = new URL(href ?? "", phone.url()).toString();
    const manifest = await phone.evaluate(async (url) => (await fetch(url)).json(), manifestUrl);
    expect(manifest.name).toBe(BRAND.name);
    const pictures = (manifest.icons as { src: string; type: string }[]).filter(
      (one) => one.type === "image/png",
    );
    expect(pictures.map((one) => one.src).sort()).toEqual([
      "icons/icon-192.png",
      "icons/icon-512.png",
    ]);
    for (const one of pictures) {
      const side = Number(/icon-(\d+)\.png/.exec(one.src)?.[1]);
      const size = await phone.evaluate(async (url) => {
        const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
        const view = new DataView(bytes.buffer);
        return {
          png: bytes[1] === 0x50 && bytes[2] === 0x4e,
          width: view.getUint32(16),
          height: view.getUint32(20),
        };
      }, new URL(one.src, manifestUrl).toString());
      expect(size, one.src).toEqual({ png: true, width: side, height: side });
    }
    // The worker has taken hold of the page; an answer of the server is asked for, and nothing of it may be kept.
    await phone.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await phone.evaluate(async (path) => (await fetch(path)).status, "/api/v1/health");
    const kept = await phone.evaluate(async () => {
      const paths: string[] = [];
      for (const name of await caches.keys()) {
        for (const request of await (await caches.open(name)).keys())
          paths.push(new URL(request.url).pathname);
      }
      return paths;
    });
    expect(kept.filter((path) => path.startsWith("/api/"))).toEqual([]);
    expect(kept.some((path) => path.startsWith("/m/assets/"))).toBe(true);
    await context.close();
  });

  test("every tab is kept in both languages and both themes, fits a phone, and has no finding of accessibility", async ({
    browser,
  }) => {
    for (const [language, theme] of [
      ["en", "light"],
      ["el", "dark"],
      ["el", "light"],
    ] as const) {
      const context = await browser.newContext({
        ...TRUSTING,
        viewport: { width: 390, height: 844 },
        locale: language === "el" ? "el-GR" : "en-GB",
        colorScheme: theme,
      });
      try {
        // The phone keeps its language under its own key, and the page follows the colour scheme of the browser.
        await context.addInitScript((kept) => {
          if (location.protocol.startsWith("http")) localStorage.setItem("phone.language", kept);
        }, language);
        const phone = await context.newPage();
        await pairPhone(
          phone,
          server,
          await wordsFor(server, true),
          `Language phone ${language} ${theme}`,
          language === "el",
        );
        for (let index = 0; index < 4; index += 1) {
          await phone.locator("nav.tabs button").nth(index).click();
          await expect(phone.locator("html"), `${language} ${theme} tab ${index}`).toHaveAttribute(
            "lang",
            language,
          );
          await isAccessible(phone);
          await fitsIn(phone);
        }
        await phone.close();
      } finally {
        await context.close();
      }
    }
  });

  test("a keyboard reaches the tabs and the controls, and each one shows where the focus is", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Keyboard phone");
    await phone
      .getByRole("navigation", { name: "Sections" })
      .getByRole("button", { name: "Chat" })
      .focus();
    await phone.keyboard.press("Enter");
    await expect(phone.getByRole("heading", { name: "Sessions" })).toBeVisible();
    const unseen: string[] = [];
    let visited = 0;
    /** What is wrong with the focus as it is drawn now: nothing, or that nobody sees it. Null when it has left the page. */
    const focused = () =>
      phone.evaluate(() => {
        const element = document.activeElement;
        // Past the last control the focus leaves the page: there is nothing to show then.
        if (!(element instanceof HTMLElement) || element === document.body) return null;
        const style = getComputedStyle(element);
        return style.outlineStyle === "none" || style.outlineWidth === "0px"
          ? `${element.tagName} shows no focus`
          : "";
      });
    // Every control of each of the four screens, one after the other, by the keyboard alone.
    for (const name of ["Chat", "Voice", "Approvals", "Status"]) {
      await phone.getByRole("button", { name, exact: true }).focus();
      await phone.keyboard.press("Enter");
      const controls = await phone.locator("button:enabled, textarea").count();
      const before = visited;
      await phone.evaluate(() => (document.activeElement as HTMLElement).blur());
      for (let step = 0; step <= controls; step += 1) {
        await phone.keyboard.press("Tab");
        const seen = await focused();
        if (seen === null) continue;
        visited += 1;
        if (seen !== "") unseen.push(`${name}: ${seen}`);
      }
      expect(visited - before, name).toBeGreaterThanOrEqual(controls - 1);
    }
    expect(unseen).toEqual([]);
    await phone.close();
  });

  test("every control of the phone is at least 44 points wide and high, at a phone's width", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await pairPhone(phone, server, await wordsFor(server, true), "Touch phone");
    for (let index = 0; index < 4; index += 1) {
      await phone.locator("nav.tabs button").nth(index).click();
      const small = await smallControls(phone);
      expect(small, `tab ${index}`).toEqual([]);
    }
    await phone.close();
  });

  test("each screen has one main action at most, in the lower part where a thumb reaches it, and nothing lies under the edges of the phone", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    await lab.run("run-thumb");
    const phone = await context.newPage();
    const [width, height] = [390, 844];
    await phone.setViewportSize({ width, height });
    // The edges of a phone with round corners and a bar at its foot, as such a phone tells them to its browser.
    const edges = { top: 47, bottom: 34, left: 0, right: 0 };
    const session = await context.newCDPSession(phone);
    await session.send("Emulation.setSafeAreaInsetsOverride" as never, { insets: edges } as never);
    await pairPhone(phone, server, await wordsFor(server, true), "Thumb phone");
    const top = await phone.locator("header h1").boundingBox();
    expect(top?.y ?? 0).toBeGreaterThanOrEqual(edges.top);
    for (const [name, main] of [
      ["Chat", "Send"],
      ["Voice", "Hold to speak"],
      ["Approvals", null],
      ["Status", null],
    ] as const) {
      const tab = phone.getByRole("button", { name, exact: true });
      const box = await tab.boundingBox();
      expect((box?.y ?? height) + (box?.height ?? 0), name).toBeLessThanOrEqual(
        height - edges.bottom,
      );
      expect(box?.y ?? 0, name).toBeGreaterThan(height * 0.75);
      await tab.click();
      await expect(phone.getByRole("heading", { level: 2 }).first()).toBeVisible();
      if (main === null) {
        await expect(phone.locator("button.primary"), name).toHaveCount(0);
        continue;
      }
      if (name === "Chat") await phone.getByLabel("Message").fill("Thumb.");
      const action = phone.getByRole("button", { name: main, exact: true });
      await action.scrollIntoViewIfNeeded();
      const place = await action.boundingBox();
      expect(place?.y ?? 0, name).toBeGreaterThan(height * 0.4);
      expect((place?.y ?? height) + (place?.height ?? 0), name).toBeLessThanOrEqual(box?.y ?? 0);
      if (name === "Chat") await phone.getByLabel("Message").fill("");
      // While there is nothing to send, the button to speak is the only one that calls for a press.
      await expect(phone.locator("button.primary:enabled"), name).toHaveCount(0);
    }
    await phone.close();
  });

  test("the page keeps its motion still when the phone asks for less of it", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.emulateMedia({ reducedMotion: "reduce" });
    await pairPhone(phone, server, await wordsFor(server, true), "Motion phone");
    // A probe with a class that sets a one-second transition, as the page's own rules do. The sheet is added through the
    // style sheets of the page, which its content security policy allows; with less motion asked, the browser runs it in a
    // hundredth of a millisecond at most.
    const longest = await phone.evaluate(() => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(".probe { transition: opacity 1s; }");
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      const probe = document.createElement("div");
      probe.className = "probe";
      document.body.append(probe);
      const duration = getComputedStyle(probe).transitionDuration;
      probe.remove();
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => one !== sheet);
      return Math.max(
        ...duration
          .split(",")
          .map((part) => (part.trim().endsWith("ms") ? parseFloat(part) : parseFloat(part) * 1000)),
      );
    });
    expect(longest).toBeLessThanOrEqual(1);
    await phone.close();
  });

  test("a conversation of two messages shows both answers in order, live and after a new load, and an ended run is not asked again", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const first = await lab.run("run-two-first");
    const { session_id } = await lab.at.system.call("run.get", { run_id: "run-two-first" });
    await first.says("The first answer is here.");
    await first.ends();
    const phone = await context.newPage();
    const asked: string[] = [];
    phone.on("request", (request) => {
      if (request.url().includes("/api/v1/runs/run-two-first/events")) asked.push(request.url());
    });
    await pairPhone(phone, server, await wordsFor(server, true), "Two answers phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("The first answer is here.")).toBeVisible({ timeout: 15_000 });
    // The second message begins a second run in the same session. The phone sees it without a new load of the page.
    const second = await lab.run("run-two-second", "demo", session_id);
    await second.says("The second answer is live.");
    await expect(phone.getByText("The second answer is live.")).toBeVisible({ timeout: 30_000 });
    await second.says(" It goes on.");
    await expect(phone.getByText("The second answer is live. It goes on.")).toBeVisible({
      timeout: 15_000,
    });
    await second.ends();
    // The first run has ended: it was read once, and the phone does not ask for it again.
    await phone.waitForTimeout(4_000);
    expect(asked).toHaveLength(1);
    // The conversation is a log that a screen reader does not read piece by piece.
    expect(await phone.locator('[role="log"]').count()).toBe(0);
    await phone.reload();
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("The first answer is here.")).toBeVisible({ timeout: 15_000 });
    await expect(phone.getByText("The second answer is live. It goes on.")).toBeVisible();
    const inOrder = await phone.evaluate(() => {
      const text = document.body.textContent;
      return text.indexOf("The first answer is here.") < text.indexOf("The second answer is live.");
    });
    expect(inOrder).toBe(true);
    await phone.close();
  });

  test("a break in the middle of the second answer leaves nothing out and nothing twice", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const first = await lab.run("run-break-first");
    const { session_id } = await lab.at.system.call("run.get", { run_id: "run-break-first" });
    await first.ends();
    const second = await lab.run("run-break-second", "demo", session_id);
    await second.says("Part one of the answer. ");
    // The events that the stream has sent so far. The first stream of the run ends after them, as a line that drops does.
    const sent = await lab.at.system.call("run.events", {
      run_id: "run-break-second",
      after_seq: 0,
      limit: 100,
    });
    const body = sent.events
      .map((event) => `id: ${event.run_seq}\nevent: event\ndata: ${JSON.stringify({ event })}\n\n`)
      .join("");
    const phone = await context.newPage();
    let asks = 0;
    await phone.route("**/api/v1/runs/run-break-second/events", async (route) => {
      asks += 1;
      if (asks === 1) {
        await route.fulfill({ status: 200, contentType: "text/event-stream", body });
      } else {
        await route.continue();
      }
    });
    await pairPhone(phone, server, await wordsFor(server, true), "Break phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("Part one of the answer.")).toBeVisible({ timeout: 15_000 });
    await second.says("Part two of the answer.");
    await expect(phone.getByText("Part one of the answer. Part two of the answer.")).toBeVisible({
      timeout: 30_000,
    });
    await second.ends();
    const text = await phone.evaluate(() => document.body.textContent);
    expect(text.split("Part one of the answer.")).toHaveLength(2);
    expect(text.split("Part two of the answer.")).toHaveLength(2);
    expect(asks).toBeGreaterThanOrEqual(2);
    await phone.close();
  });

  test("the branch of a session is text of others: a direction mark in its name is shown made visible, never as a mark", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const worker = await lab.run("run-branch-mark");
    const { session_id } = await lab.at.system.call("run.get", { run_id: "run-branch-mark" });
    // stands in: a branch name that someone typed with a direction mark in it, set in the row of its session as the ledger would keep it.
    lab.ledger(
      "UPDATE sessions SET git_branch = ? WHERE session_id = ?",
      "feature\u202Eabc",
      session_id,
    );
    await worker.says("Branch check.");
    await worker.ends();
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Branch phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    const row = phone.getByRole("button", { name: /demo/ }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await expect(row).toContainText("feature");
    const text = (await row.textContent()) ?? "";
    expect(text).not.toContain("\u202E");
    expect(text).toContain("abc");
    await phone.close();
  });

  test("a run that stopped and goes on again shows its new end, and what was read before is not read twice", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const worker = await lab.run("run-resume-show");
    await worker.says("Before the stop.");
    // stands in: a worker that leaves without a word leaves its run paused, as the run tests set it; the kernel resumes only such a run.
    lab.ledger("UPDATE runs SET state = 'paused' WHERE run_id = ?", "run-resume-show");
    worker.leaves();
    // The kernel counts a worker alive for five seconds after its last connection has ended.
    await new Promise((done) => setTimeout(done, 5_500));
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Resume phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByText("Before the stop.")).toBeVisible({ timeout: 15_000 });
    // The person resumes the run, and a new worker says the rest. The phone sees the new end without a new load.
    const resumed = await lab.resume("run-resume-show");
    await resumed.says("After the resume.");
    await resumed.ends();
    await expect(phone.getByText("After the resume.")).toBeVisible({ timeout: 40_000 });
    await expect(phone.getByText("Before the stop.")).toHaveCount(1);
    await phone.close();
  });

  test("a session of twelve runs shows the last ten once and in order, with no refusal, never more than two streams, and approvals still load", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const pad = (turn: number) => `Turn ${String(turn).padStart(2, "0")}.`;
    const first = await lab.run("run-many-01");
    const { session_id } = await lab.at.system.call("run.get", { run_id: "run-many-01" });
    await first.says(pad(1));
    await first.ends();
    for (let turn = 2; turn <= 12; turn += 1) {
      const worker = await lab.run(`run-many-${String(turn).padStart(2, "0")}`, "demo", session_id);
      await worker.says(pad(turn));
      await worker.ends();
    }
    const phone = await context.newPage();
    let refused = 0;
    phone.on("response", (response) => {
      if (response.status() === 429) refused += 1;
    });
    // The streams open on the server at this moment, sampled while the phone reads.
    const streams: number[] = [];
    const sampler = setInterval(() => streams.push(server.streams), 10);
    try {
      await pairPhone(phone, server, await wordsFor(server, true), "Many phone");
      await phone.getByRole("button", { name: "Chat" }).click();
      const turns = phone.locator("li.turn:not(.mine) > p.said");
      const lastTen = Array.from({ length: 10 }, (_, index) => pad(index + 3));
      await expect.poll(() => turns.allTextContents(), { timeout: 60_000 }).toEqual(lastTen);
      await phone.getByRole("button", { name: "Approvals" }).click();
      await expect(phone.getByText("Nothing waits for you.")).toBeVisible({ timeout: 15_000 });
      await phone.getByRole("button", { name: "Chat" }).click();
      await phone.getByRole("button", { name: "Earlier messages" }).click();
      const all = Array.from({ length: 12 }, (_, index) => pad(index + 1));
      await expect.poll(() => turns.allTextContents(), { timeout: 30_000 }).toEqual(all);
    } finally {
      clearInterval(sampler);
    }
    expect(refused).toBe(0);
    expect(Math.max(...streams)).toBeLessThanOrEqual(2);
    await phone.close();
  });

  test("a stream that the real limit of four refuses waits and asks again, and reads its run once a place is free", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const holders: Awaited<ReturnType<Lab["run"]>>[] = [];
    // The holding runs are in sessions of their own: they take the places of this phone, and nothing of its conversation.
    for (let index = 1; index <= 4; index += 1) {
      const worker = await lab.run(`run-limit-hold-${index}`);
      await worker.says(`Holding ${index}.`);
      holders.push(worker);
    }
    // The holding runs come first, so that the first run's session is the newest one, which the chat shows.
    const first = await lab.run("run-limit-first");
    await first.says("Before the limit.");
    await first.ends();
    const phone = await context.newPage();
    let refused = 0;
    let asked = 0;
    phone.on("response", (response) => {
      if (response.status() === 429) refused += 1;
    });
    phone.on("request", (request) => {
      if (request.url().includes("/api/v1/runs/run-limit-first/events")) asked += 1;
    });
    await pairPhone(phone, server, await wordsFor(server, true), "Limit phone");
    // Four streams of this phone hold all its places: the page's own token opens them, as the page would.
    const token = await phone.evaluate(() => sessionStorage.getItem("phone.token") ?? "");
    await phone.evaluate(
      ({ ids, header, kept }) => {
        const holds = new Map<string, AbortController>();
        for (const id of ids) {
          const controller = new AbortController();
          holds.set(id, controller);
          fetch(`/api/v1/runs/${id}/events`, {
            headers: { [header]: kept },
            signal: controller.signal,
            credentials: "same-origin",
            // intentionally ignored: the hold is aborted on purpose at the end of the test, and that abort is this error.
          }).catch(() => undefined);
        }
        (window as unknown as { holds: Map<string, AbortController> }).holds = holds;
      },
      {
        ids: [1, 2, 3, 4].map((index) => `run-limit-hold-${index}`),
        header: CSRF_HEADER,
        kept: token,
      },
    );
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect.poll(() => refused, { timeout: 30_000 }).toBeGreaterThan(0);
    // While the place is refused, the phone waits and asks again by itself, and it does not say that the conversation is refused.
    await expect.poll(() => asked, { timeout: 12_000 }).toBeGreaterThanOrEqual(3);
    await expect(phone.getByText("The conversation cannot be read from this phone.")).toHaveCount(
      0,
    );
    // The places are given back: the holding streams end, and the phone asks again and reads its runs.
    await phone.evaluate(() => {
      for (const controller of (
        window as unknown as { holds: Map<string, AbortController> }
      ).holds.values()) {
        controller.abort();
      }
    });
    // A place is given back when the server notices that the holding streams have gone: it may take a keepalive.
    await expect(phone.getByText("Before the limit.")).toBeVisible({ timeout: 40_000 });
    for (const worker of holders) await worker.ends();
    await phone.close();
  });

  test("the tabs keep each label on one line, at 320 pixels, in both languages", async ({
    browser,
  }) => {
    for (const language of ["en", "el"] as const) {
      const context = await browser.newContext({
        viewport: { width: 320, height: 700 },
        locale: language === "el" ? "el-GR" : "en-US",
        ...TRUSTING,
      });
      await context.addInitScript((kept: string) => {
        if (location.protocol === "http:" && self === top)
          localStorage.setItem("phone.language", kept);
      }, language);
      const phone = await context.newPage();
      await pairPhone(
        phone,
        server,
        await wordsFor(server, true),
        `Tabs phone ${language}`,
        language === "el",
      );
      const tabs = phone.locator("nav.tabs button");
      for (let index = 0; index < 4; index += 1) {
        const tab = tabs.nth(index);
        // Each line of the label has its own top edge: one top edge means one line, and a word is never cut in two.
        const lines = await tab.locator("span").evaluate((label) => {
          const range = document.createRange();
          range.selectNodeContents(label);
          return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
        });
        expect(lines, `${language} tab ${index}`).toBe(1);
        expect(await tab.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
      }
      expect(
        await phone
          .locator("nav.tabs")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      ).toBe(true);
      await context.close();
    }
  });

  test("the tabs at 200 percent text in Greek, at 320 pixels, keep each label whole and take two rows when the four do not fit one", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      viewport: { width: 320, height: 640 },
      locale: "el-GR",
      ...TRUSTING,
    });
    await context.addInitScript((kept: string) => {
      if (location.protocol === "http:" && self === top)
        localStorage.setItem("phone.language", kept);
    }, "el");
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Big text phone", true);
    // The root size is set by script, as in the test above: the page's policy allows no inline style.
    await phone.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    const tabs = phone.locator("nav.tabs button");
    expect(await tabs.count()).toBe(4);
    const tops = new Set<number>();
    for (let index = 0; index < 4; index += 1) {
      const tab = tabs.nth(index);
      const box = await tab.boundingBox();
      expect(box, `tab ${index} is drawn`).not.toBeNull();
      // A label that is wider than the phone would be cut at its right edge: the whole button must be inside the screen.
      expect(box?.x ?? -1, `tab ${index} starts inside`).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0), `tab ${index} ends inside`).toBeLessThanOrEqual(
        320,
      );
      tops.add(Math.round(box?.y ?? 0));
      expect(
        await tab.evaluate((element) => element.scrollWidth <= element.clientWidth),
        `tab ${index} has no cut text`,
      ).toBe(true);
    }
    // The four labels fit one row or two rows, and never three: a row that is cut would be the fault.
    expect(tops.size).toBeLessThanOrEqual(2);
    expect(
      await phone
        .locator("nav.tabs")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await isAccessible(phone);
    await context.close();
  });
  test("the whole text of a long answer opens on a sheet that keeps the keyboard inside it, and Escape closes it to the button that opened it", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const worker = await lab.run("run-sheet-keys");
    await worker.says("A long answer. ".repeat(40));
    await worker.ends();
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Sheet phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    const open = phone.getByRole("button", { name: "Open the whole text" });
    await expect(open).toBeVisible({ timeout: 15_000 });
    await open.focus();
    await phone.keyboard.press("Enter");
    const sheet = phone.getByRole("dialog");
    await expect(sheet).toBeVisible();
    // The sheet covers the whole screen: its box is as big as the screen and starts at its top-left corner.
    const screen = phone.viewportSize() ?? { width: 0, height: 0 };
    expect(await sheet.boundingBox()).toEqual({
      x: 0,
      y: 0,
      width: screen.width,
      height: screen.height,
    });
    const close = sheet.getByRole("button", { name: "Close" });
    await expect(close).toBeFocused();
    for (let step = 0; step < 3; step += 1) {
      await phone.keyboard.press("Tab");
      await expect(close).toBeFocused();
    }
    await phone.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(open).toBeFocused();
    await phone.close();
  });

  test("a message whose answer was lost begins one run, however often its button is pressed", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    await lab.run("run-chat-lost");
    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Lost answer phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await phone.getByLabel("Message").fill("Begin once, please.");
    const before = begun.length;
    // The server takes the message and begins the run, but its answer never reaches the phone.
    await phone.route("**/api/v1/sessions/*/messages", async (route) => {
      await route.fetch();
      await route.abort("failed");
    });
    await phone.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      phone.getByRole("status").filter({ hasText: "may or may not have reached the server" }),
    ).toBeVisible({ timeout: 15_000 });
    await phone.unroute("**/api/v1/sessions/*/messages");
    // The same text is pressed again: it is the same message, so the same change goes out and the run is not begun again.
    await phone.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      phone.getByText("Your message was sent. The run starts on the computer."),
    ).toBeVisible();
    expect(begun.length - before).toBe(1);
    await phone.close();
  });

  test("a message to a session is sent once", async ({ context }) => {
    await prefers(context, { language: "en" });
    await lab.run("run-chat-phone");
    // A phone that only reads has no field for a message, because a message starts a run. It says so, and says where that is changed.
    const reader = await context.newPage();
    await pairPhone(reader, server, await wordsFor(server, false), "Reading phone");
    await reader.getByRole("button", { name: "Chat" }).click();
    await expect(
      reader.getByText("This phone only reads, so it sends no message: a message begins a run."),
    ).toBeVisible({ timeout: 15_000 });
    await expect(reader.getByRole("textbox")).toHaveCount(0);
    // The page is not what stops it: the server refuses the message of this phone too, and no run begins.
    const before = begun.length;
    const { session_id } = await lab.at.system.call("run.get", { run_id: "run-chat-phone" });
    const refused = await reader.evaluate(
      async ({ id, header }) => {
        const answer = await fetch(`/api/v1/sessions/${id}/messages`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [header]: sessionStorage.getItem("phone.token") ?? "",
          },
          body: JSON.stringify({ command_id: "reader-message", text: "Please read the notes." }),
        });
        return answer.status;
      },
      { id: session_id, header: CSRF_HEADER },
    );
    expect(refused).toBe(403);
    expect(begun).toHaveLength(before);
    await reader.close();

    const phone = await context.newPage();
    await pairPhone(phone, server, await wordsFor(server, true), "Chat phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByRole("heading", { name: "Sessions" })).toBeVisible();
    await phone.getByLabel("Message").fill("Please read the notes.");
    const posted: string[] = [];
    phone.on("request", (request) => {
      if (request.method() === "POST") posted.push(new URL(request.url()).pathname);
    });
    await phone.getByRole("button", { name: "Send", exact: true }).dblclick();
    await expect(
      phone.getByText("Your message was sent. The run starts on the computer."),
    ).toBeVisible();
    expect(posted.filter((path) => path.endsWith("/messages"))).toHaveLength(1);
    await phone.close();
  });

  test.describe("in Greek", () => {
    test.use({ locale: "el-GR" });

    test("the phone speaks Greek when the phone is set to Greek", async ({ page }) => {
      await page.goto(`${homeOf(server)}/m/`);
      await expect(
        page.getByRole("heading", { name: "Σύνδεση αυτού του τηλεφώνου" }),
      ).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("lang", "el");
      await isAccessible(page);
    });
  });
});
