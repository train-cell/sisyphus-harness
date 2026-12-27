/**
 * A conversation that a person can use on a phone (plan H13, H15 "Mobile"): long ones within the few requests that a phone has, a message that
 * belongs to its conversation, the page that follows the newest words only while somebody is there, the keyboard that covers no field, and
 * a screen reader that is told the end and not each piece. The kernel is real.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers } from "../../../packages/bff/test/support/web.ts";
import { expect, fitsIn, prefers, test } from "./support/pages.ts";
import { phoneIn } from "./support/phone.ts";

const project = { id: "demo", name: "demo", branch: async () => "main" };
const IN_TIME = { timeout: 30_000 };

test.describe("a conversation on a phone", () => {
  test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });

  let lab: Lab;
  let server: WebServer;
  /** What the terminal was asked to begin: the conversation, and the words. */
  const begun: { readonly session_id: string; readonly goal: string }[] = [];
  test.beforeAll(async () => {
    lab = await Lab.open();
    const { cert, key } = testCertificate();
    // stands in: the terminal that continues a session, which lives outside of this server.
    const continueRun = async (wish: { readonly session_id: string; readonly goal: string }) => {
      begun.push({ session_id: wish.session_id, goal: wish.goal });
      return { run_id: `run-after-${begun.length}`, session_id: wish.session_id };
    };
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      ports: { ...lab.ports, project, continueRun },
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });
  async function open(context: BrowserContext, name: string): Promise<Page> {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, server, name);
    await phone.getByRole("button", { name: "Chat" }).click();
    return phone;
  }
  const sessionOf = async (run_id: string) =>
    (await lab.at.system.call("run.get", { run_id })).session_id;

  test("a conversation of a hundred and twenty runs is listed in few requests, is read to its beginning, and never uses up what the phone may ask", async ({
    context,
  }) => {
    test.setTimeout(240_000);
    const first = await lab.run("run-long-000");
    const session = await sessionOf("run-long-000");
    await first.says("Turn 000.");
    await first.ends();
    first.leaves();
    for (let turn = 1; turn < 120; turn += 1) {
      const worker = await lab.run(`run-long-${String(turn).padStart(3, "0")}`, "demo", session);
      await worker.ends();
      worker.leaves();
    }
    const phone = await open(context, "Long phone");
    const lists: string[] = [];
    const refused: string[] = [];
    phone.on("response", (response) => {
      const { pathname, search } = new URL(response.url());
      if (pathname === "/api/v1/runs") lists.push(search);
      if (response.status() === 429) refused.push(pathname);
    });
    const earlier = phone.getByRole("button", { name: "Earlier messages" });
    for (let press = 1; press < 12; press += 1) {
      const answered = phone.waitForResponse((one) =>
        one.url().includes(`limit=${Math.min(press * 10 + 10, 100)}`),
      );
      await earlier.click();
      await answered;
    }
    // The oldest message of all is there, and nothing older is offered.
    await expect(phone.getByText("Turn 000.")).toBeVisible({ timeout: 150_000 });
    await expect(earlier).toHaveCount(0);
    // A hundred and twenty runs are two requests of a list, not twelve.
    lists.length = 0;
    await expect.poll(() => lists.length, IN_TIME).toBeGreaterThanOrEqual(4);
    const looks = lists.filter((search) => !search.includes("cursor")).length;
    expect(lists.length).toBeLessThanOrEqual(looks * 2);
    // The limit of a phone is 120 requests in a minute, for everything together. The page stays under it by itself.
    expect(refused).toEqual([]);
    await phone.close();
  });

  test("what is written stays while the person looks at a question, and a message whose answer was lost belongs to its conversation", async ({
    context,
  }) => {
    const other = await lab.run("run-chat-other");
    await other.says("The other conversation.");
    const newest = await lab.run("run-chat-newest");
    await newest.says("The newest conversation.");
    const phone = await open(context, "Drafting phone");
    await expect(phone.getByText("The newest conversation.")).toBeVisible(IN_TIME);
    const field = phone.getByLabel("Message");
    await field.fill("Send this to one of them.");
    await phone.getByRole("button", { name: "Approvals" }).click();
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(field).toHaveValue("Send this to one of them.");

    // The answer of the first message is lost on the line. The same words to another conversation are another message.
    await phone.route("**/api/v1/sessions/*/messages", async (route) => {
      await route.fetch();
      await route.abort("failed");
    });
    const send = phone.getByRole("button", { name: "Send", exact: true });
    await send.click();
    await expect(phone.getByText("may or may not have reached the server")).toBeVisible();
    await phone.unroute("**/api/v1/sessions/*/messages");
    const choose = phone.getByRole("button", { name: /^Conversation/ });
    await expect(choose).toHaveAttribute("aria-expanded", "false");
    await choose.click();
    const rows = phone.locator("ul.plain:visible button.line");
    await expect(rows.first()).toHaveAttribute("aria-pressed", "true");
    await rows.nth(1).click();
    await expect(phone.getByText("The other conversation.")).toBeVisible(IN_TIME);
    await expect(field).toHaveValue("Send this to one of them.");
    await send.click();
    await expect(
      phone.getByText("Your message was sent. The run starts on the computer."),
    ).toBeVisible();
    expect(begun.map((one) => one.session_id)).toEqual([
      await sessionOf("run-chat-newest"),
      await sessionOf("run-chat-other"),
    ]);
    await phone.close();
  });

  test("the page goes with the newest words while the person is at the end, and stays where somebody reads further up", async ({
    context,
  }) => {
    const worker = await lab.run("run-follow");
    for (let turn = 1; turn <= 25; turn += 1) {
      await worker.says(`Paragraph ${turn}.\n\n`);
    }
    const phone = await open(context, "Following phone");
    await expect(phone.getByText("Paragraph 25.")).toBeVisible(IN_TIME);
    const fromEnd = () =>
      phone.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight - window.scrollY,
      );
    await expect.poll(fromEnd).toBeLessThan(5);
    await worker.says("The newest of all.");
    await expect(phone.getByText("The newest of all.")).toBeInViewport(IN_TIME);

    await phone.evaluate(() => window.scrollTo(0, 200));
    const newest = phone.getByRole("button", { name: "Go to the newest" });
    await expect(newest).toBeVisible();
    await worker.says(" And one more, while somebody reads the beginning.");
    await expect(phone.getByText("while somebody reads the beginning.")).toBeAttached(IN_TIME);
    expect(await phone.evaluate(() => window.scrollY)).toBe(200);
    await newest.click();
    await expect.poll(fromEnd).toBeLessThan(5);
    await expect(newest).toHaveCount(0);
    await phone.close();
  });

  test("the keyboard of the phone covers neither the field nor the words that are typed into it", async ({
    context,
  }) => {
    await lab.run("run-keyboard");
    const phone = await open(context, "Typing phone");
    const field = phone.getByLabel("Message");
    await field.click();
    const keyboard = (height: number) =>
      phone.evaluate((high) => {
        const seen = window.visualViewport;
        if (seen === null) throw new Error("this browser says what can be seen");
        // stands in: the keyboard of a phone, which no browser of a computer has. A phone tells the page of it exactly so: the part of the
        // page that can be seen gets lower, and the page itself does not.
        Object.defineProperty(seen, "height", {
          configurable: true,
          get: () => window.innerHeight - high,
        });
        seen.dispatchEvent(new Event("resize"));
      }, height);
    await keyboard(340);
    const free = 844 - 340;
    await expect(phone.locator("nav.tabs")).toBeHidden();
    await expect
      .poll(async () => {
        const box = await field.boundingBox();
        return box !== null && box.y >= 0 && box.y + box.height <= free;
      })
      .toBe(true);
    await phone.keyboard.type("Typed above the keyboard.");
    await expect(field).toHaveValue("Typed above the keyboard.");
    // The button to send it can be brought above the keyboard too.
    await phone.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const send = await phone.getByRole("button", { name: "Send", exact: true }).boundingBox();
    expect((send?.y ?? 844) + (send?.height ?? 0)).toBeLessThanOrEqual(free);
    await keyboard(0);
    await expect(phone.locator("nav.tabs")).toBeVisible();
    await phone.close();
  });

  test("a screen reader is told the end of a run and a question, once, and never each piece of the answer", async ({
    context,
  }) => {
    const worker = await lab.run("run-spoken");
    await worker.says("First piece. ");
    const phone = await open(context, "Listening phone");
    await expect(phone.getByText("First piece.")).toBeVisible(IN_TIME);
    // Everything that changes in a live region is what a screen reader says by itself.
    await phone.evaluate(() => {
      const said: string[] = [];
      const live =
        '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
      new MutationObserver((changes) => {
        for (const { target } of changes) {
          const one = target instanceof Element ? target : target.parentElement;
          const region = one?.closest(live);
          if (region) said.push((region.textContent ?? "").trim());
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
      (window as unknown as { said: string[] }).said = said;
    });
    const said = () =>
      phone.evaluate(() =>
        (window as unknown as { said: string[] }).said.filter((one) => one !== ""),
      );
    for (let piece = 2; piece <= 12; piece += 1) await worker.says(`Piece number ${piece}. `);
    await expect(phone.getByText("Piece number 12.")).toBeVisible(IN_TIME);
    expect((await said()).filter((one) => /piece/i.test(one))).toEqual([]);
    const { approval_id, summary } = await lab.question("run-spoken", "touch spoken-note.txt");
    // The worker of a run writes down that it has asked, as the runtime does it.
    await worker.event({ event_type: "approval_needed", payload: { approval_id, summary } });
    await expect.poll(said, IN_TIME).toContain("A question waits for you under Approvals.");
    await worker.ends();
    await expect.poll(said, IN_TIME).toContain("The run has ended.");
    const all = await said();
    expect(all.filter((one) => one === "The run has ended.")).toHaveLength(1);
    expect(all.filter((one) => /piece/i.test(one))).toEqual([]);
    await phone.close();
  });

  test("every screen with something in it fits 320 pixels with text at 200 percent, and no two controls lie over each other", async ({
    context,
  }) => {
    const worker = await lab.run("run-large-text");
    await worker.says(
      "A long answer with aVeryLongWordThatHasNoPlaceToBreakAnywhereInIt. ".repeat(12),
    );
    const phone = await open(context, "Large text phone");
    await lab.question("run-large-text", `touch ${"large-text-note-".repeat(12)}`);
    await phone.setViewportSize({ width: 320, height: 640 });
    await phone.evaluate(() => {
      document.documentElement.style.fontSize = "200%";
    });
    /** Controls that lie over each other, and texts that are cut inside of their own box. The tabs stay over the page, so they count alone. */
    const faults = () =>
      phone.evaluate(() => {
        const boxes = [
          ...document.querySelectorAll<HTMLElement>("main button, main textarea, main input"),
        ]
          .filter((one) => one.offsetParent !== null && !one.classList.contains("to-newest"))
          .map((one) => ({ name: one.textContent, box: one.getBoundingClientRect() }));
        const over = boxes.flatMap((a, at) =>
          boxes
            .slice(at + 1)
            .filter(
              (b) =>
                a.box.left < b.box.right - 1 &&
                b.box.left < a.box.right - 1 &&
                a.box.top < b.box.bottom - 1 &&
                b.box.top < a.box.bottom - 1,
            )
            .map((b) => `${a.name} over ${b.name}`),
        );
        const cut = [...document.querySelectorAll<HTMLElement>("button, .state, dd, h1, h2, h3")]
          .filter((one) => one.offsetParent !== null && one.scrollWidth > one.clientWidth + 1)
          .filter((one) => getComputedStyle(one).display !== "inline")
          .map((one) => `${one.tagName} ${one.textContent}`);
        // A word of a button that goes over two lines is read as two words.
        const torn = [...document.querySelectorAll<HTMLElement>("button")]
          .filter((one) => one.offsetParent !== null)
          .flatMap((one) => {
            const texts = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
            const found: string[] = [];
            while (texts.nextNode()) {
              const node = texts.currentNode;
              for (const { 0: word, index } of (node.textContent ?? "").matchAll(/\p{L}+/gu)) {
                const range = document.createRange();
                range.setStart(node, index);
                range.setEnd(node, index + word.length);
                const lines = new Set(
                  [...range.getClientRects()].map((box) => Math.round(box.top)),
                );
                if (lines.size > 1) found.push(`torn: ${word}`);
              }
            }
            return found;
          });
        return [...over, ...cut, ...torn];
      });
    await expect(phone.getByRole("button", { name: "Open the whole text" })).toBeVisible(IN_TIME);
    // In English, and then in Greek, whose words are longer.
    for (const language of ["en", "el"]) {
      if (language === "el") await phone.getByRole("button", { name: "Ελληνικά" }).click();
      for (let tab = 0; tab < 4; tab += 1) {
        await phone.locator("nav.tabs button").nth(tab).click();
        await expect(phone.getByRole("heading", { level: 2 }).first()).toBeVisible();
        await fitsIn(phone);
        expect(await faults(), `${language} ${tab}`).toEqual([]);
      }
    }
    await phone.getByRole("button", { name: "Εγκρίσεις", exact: true }).click();
    await phone.getByRole("button", { name: "Άνοιγμα λεπτομερειών" }).last().click(IN_TIME);
    await phone.getByRole("button", { name: "Έγκριση", exact: true }).click();
    await fitsIn(phone);
    expect(await faults(), "a question").toEqual([]);
    await phone.close();
  });
});
