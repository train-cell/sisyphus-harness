/** Following a run that is long, that goes on, and whose text comes from somebody who cannot be trusted (plan H13, §7.8). */
import type { Page } from "@playwright/test";
import { Lab, type Worker } from "../../../packages/bff/test/support/lab.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let lab: Lab;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  lab = Lab.in(stage.shop.at);
  web = await stage.web();
});
test.afterAll(() => stage.close());

let calls = 0;
/** One call of a tool from its beginning to its end. */
async function call(worker: Worker, summary: string): Promise<void> {
  calls += 1;
  const payload = { turn: 1, call: calls, tool: "read" };
  await worker.event({ event_type: "tool_start", payload: { ...payload, summary } });
  await worker.event({ event_type: "tool_result", payload: { ...payload, ok: true } });
}
async function opens(page: Page, run: string): Promise<void> {
  await signIn(page, `${new URL(web.url).origin}/runs/${run}`, await web.anotherCode());
  await expect(page.getByText(/^Live|^Ζωντανά/)).toBeVisible();
}
const toEnd = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollHeight - innerHeight - scrollY);
const p95 = (all: number[]) => all.toSorted((a, b) => a - b)[Math.ceil(all.length * 0.95) - 1] ?? 0;

test.describe("a run that goes on", () => {
  test("is followed at its end, and stays where the person reads", async ({ page }) => {
    const worker = await lab.run("run-goes-on");
    for (let at = 1; at <= 60; at += 1) await call(worker, `read file-${at}.txt`);
    await opens(page, "run-goes-on");
    const entry = (at: number) => page.getByText(`read file-${at}.txt`, { exact: true });
    await expect(entry(60)).toBeInViewport();
    await call(worker, "read file-61.txt");
    await expect(entry(61)).toBeInViewport();

    // Whoever goes up reads there, and what comes later does not take the place away.
    await page.mouse.move(300, 500);
    await page.mouse.wheel(0, -1_500);
    await expect(page.getByText(/Staying here/)).toBeVisible();
    /** The entry at the top of the window, and where it stands. */
    const place = () =>
      page.evaluate(() => {
        const all = [...document.querySelectorAll("li")];
        const first = all.find((one) => one.getBoundingClientRect().top > 250);
        return `${first?.textContent} ${Math.round(first?.getBoundingClientRect().top ?? -1)}`;
      });
    let before = "";
    const isStill = async () => {
      const last = before;
      before = await place();
      return before === last;
    };
    await expect.poll(isStill).toBe(true);
    for (let at = 62; at <= 66; at += 1) await call(worker, `read file-${at}.txt`);
    await expect(page.getByText("5 new entries")).toBeVisible();
    expect(await place()).toBe(before);
    await page.getByRole("button", { name: "Go to the latest" }).click();
    await expect(entry(66)).toBeInViewport();
    await expect(page.getByText(/Following what happens/)).toBeVisible();

    await page.getByRole("button", { name: "Stay here" }).click();
    await call(worker, "read file-67.txt");
    await expect(page.getByText("1 new entry")).toBeVisible();
    await page.getByRole("button", { name: "Go to the latest" }).click();
    await expect.poll(() => toEnd(page)).toBeLessThan(2);
    await worker.ends();
    await expect(page.getByText("Complete")).toBeVisible();
  });

  test("tells a screen reader what has changed, and not each word", async ({ page }) => {
    const worker = await lab.run("run-told");
    await opens(page, "run-told");
    await page.evaluate(() => {
      const told: string[] = [];
      Object.assign(window, { told });
      const regions = "[role=status],[role=alert],[aria-live]";
      new MutationObserver((changes) => {
        for (const { target } of changes) {
          const region = target instanceof Element ? target : target.parentElement;
          const live = region?.closest(regions);
          if (live) told.push(live.textContent ?? "");
        }
      }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    for (let at = 0; at < 30; at += 1) await worker.says(`λέξη${at} `);
    await expect(page.getByText(/λέξη29/)).toBeVisible();
    await worker.ends();
    await expect(page.getByText("Complete")).toBeVisible();
    const told = () => page.evaluate(() => (window as unknown as { told: string[] }).told);
    await expect.poll(told).toContainEqual(expect.stringMatching(/The run has ended: Stopped/));
    expect((await told()).filter((one) => /λέξη/.test(one))).toEqual([]);
  });

  test("answers each action within 200 ms, also after thousands of entries", async ({ page }) => {
    test.setTimeout(240_000);
    const worker = await lab.run("run-long");
    for (let at = 1; at <= 1_500; at += 1) await call(worker, `read long-${at}.txt`);
    await opens(page, "run-long");
    await expect(page.getByText("read long-1500.txt")).toBeInViewport();
    // Not everything is drawn, and the rest is one step away.
    // The runs at the side are a list too.
    const entries = page.getByRole("main").getByRole("listitem");
    expect(await entries.count()).toBeLessThanOrEqual(300);
    /** From the click to the picture that shows its effect. */
    const click = (name: string) =>
      page.evaluate(async (wanted) => {
        const button = [...document.querySelectorAll<HTMLElement>("button")].find((one) =>
          (one.textContent ?? "").startsWith(wanted),
        );
        if (button === undefined) throw new Error(`no ${wanted}`);
        const start = performance.now();
        // The tabs of the page listen to the press, and the buttons to the click.
        button.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
        button.click();
        await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
        return performance.now() - start;
      }, name);
    const times: number[] = [];
    for (let round = 0; round < 10; round += 1)
      for (const name of ["Checks", "Details", "Changes", "Light colors", "Dark colors"])
        times.push(await click(name));
    const numbers = `p50 ${times.toSorted((a, b) => a - b)[times.length >> 1]?.toFixed(1)} ms, p95 ${p95(times).toFixed(1)} ms`;
    test.info().annotations.push({ type: "speed", description: numbers });
    expect(p95(times)).toBeLessThanOrEqual(200);

    await page.getByRole("button", { name: /^Show \d+ earlier entries$/ }).click();
    await expect(page.getByText("read long-1000.txt")).toBeAttached();
    await worker.ends();
  });
});

const EVIL = [
  `<img src=x onerror="window.hacked=1"><script>window.hacked=2</script>`,
  `[click](javascript:window.hacked=3) <a href="javascript:window.hacked=4">here</a>`,
  "\u001b[31mκόκκινο\u001b[0m \u001b]8;;http://evil.example\u001b\\link\u001b]8;;\u001b\\ \u001b[2J\u0007",
  "http://127.0.0.1:1/x https://example.com/ok",
];

test.describe("text of tools and models", () => {
  test("is only text on the page, wherever it stands", async ({ page }) => {
    const worker = await lab.run("run-evil");
    await worker.says(...EVIL.map((line) => `${line}\n`));
    await call(worker, `read ${EVIL[0]}`);
    await worker.event({ event_type: "error", payload: { message: EVIL.join(" ") } });
    await opens(page, "run-evil");
    const main = page.locator("main");
    await expect(main).toContainText(`<script>window.hacked=2</script>`);
    await expect(main).toContainText("[click](javascript:window.hacked=3)");
    await expect(main).toContainText("κόκκινο link");
    expect(await main.locator("img, script, iframe, object, embed").count()).toBe(0);
    const links = await main
      .locator("a")
      .evaluateAll((all) =>
        all.map((one) => [
          one.getAttribute("href"),
          one.getAttribute("rel"),
          one.getAttribute("target"),
        ]),
      );
    // The page has two links of its own there. Every other one comes from the text.
    const ours = ["/work/files/run-evil", "/work/split#run=run-evil"];
    const foreign = links.filter(([href]) => !ours.includes(href ?? ""));
    expect(foreign.length).toBeGreaterThan(0);
    for (const link of foreign)
      expect(link).toEqual(["https://example.com/ok", "noopener noreferrer", "_blank"]);
    // Lines and tabs are all that is left of the signs that nobody can see.
    expect(await main.textContent()).not.toMatch(/[^\P{Cc}\n\t]|\p{Cf}/u);
    expect(
      await page.evaluate(() => (window as unknown as { hacked?: number }).hacked),
    ).toBeUndefined();
    await isAccessible(page);
  });
});

test.describe("a long command in a question", () => {
  test("is shown to its last line before the answers, and nothing has to be found by scrolling a box", async ({
    page,
  }) => {
    const worker = await lab.run("run-long-command");
    const lines = Array.from({ length: 60 }, (_, at) => `echo step ${at + 1}`);
    await lab.question("run-long-command", [...lines, "git push --force origin main"].join("\n"));
    await opens(page, "run-long-command");
    const card = page.getByRole("article");
    const command = card.getByRole("region", { name: "Command" });
    await expect(command).toContainText("git push --force origin main");
    const hidden = await command.evaluate((box) => box.scrollHeight - box.clientHeight);
    expect(hidden).toBeLessThanOrEqual(1);
    const [box, allow] = await Promise.all([
      command.boundingBox(),
      card.getByRole("button", { name: "Allow once" }).boundingBox(),
    ]);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThan(allow?.y ?? 0);
    await isAccessible(page);
    await worker.ends();
  });
});

test.describe("a command with signs that nobody sees", () => {
  test("is shown with every one of them, and with a warning", async ({ page }) => {
    const worker = await lab.run("run-unseen");
    await lab.question(
      "run-unseen",
      "./check\u200d.sh && git push origin ma\u200din\u3164 \u2800--force",
    );
    await opens(page, "run-unseen");
    const card = page.getByRole("article");
    await expect(card.getByRole("region", { name: "Command" })).toHaveText(
      "./check⟨U+200D⟩.sh && git push origin ma⟨U+200D⟩in⟨U+3164⟩ ⟨U+2800⟩--force",
    );
    await expect(card).toContainText("This command has signs that one cannot see");
    await worker.ends();
  });
});

test.describe("a small or enlarged page", () => {
  for (const language of ["el", "en"])
    test(`needs no scrolling to the side with 320 pixels, ${language}`, async ({
      page,
      context,
    }) => {
      await prefers(context, { language });
      await page.setViewportSize({ width: 320, height: 640 });
      const run = `run-small-${language}`;
      const worker = await lab.run(run);
      await worker.says("πολύ".repeat(200), "\n", `https://example.com/${"path/".repeat(60)}`);
      await call(worker, `read ${"φάκελος/".repeat(40)}a.txt`);
      await lab.question(run, `git push ${"--option-with-a-long-name ".repeat(12)}`);
      await opens(page, run);
      await expect(page.getByRole("article")).toBeVisible();
      for (const size of ["100%", "200%"]) {
        await page.evaluate((value) => {
          document.documentElement.style.fontSize = value;
        }, size);
        for (const tab of await page.getByRole("tab").all()) {
          await tab.click();
          await fitsIn(page);
        }
        await isAccessible(page);
        await page.evaluate(() => scrollTo(0, 0));
        await picture(page, `small-${language}-${size.slice(0, 3)}`, true);
        // Both answers can be pressed with a finger.
        for (const button of await page.getByRole("article").getByRole("button").all()) {
          const box = await button.boundingBox();
          expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(24);
        }
      }
      await worker.ends();
    });

  test("moves nothing for somebody who does not want it", async ({ page }) => {
    const worker = await lab.run("run-still");
    await worker.event({
      event_type: "tool_start",
      payload: { turn: 1, call: 0, tool: "read", summary: "read a.txt" },
    });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await opens(page, "run-still");
    const moving = () => page.evaluate(() => document.getAnimations().length);
    expect(await moving()).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect.poll(moving).toBeGreaterThan(0);
    await page.emulateMedia({ forcedColors: "active", contrast: "more" });
    await picture(page, "high-contrast");
    // The colors are those of the system now, and axe still counts with ours.
    await isAccessible(page, ["color-contrast"]);
    await worker.ends();
  });

  test("keeps the language and the colors that a person has chosen", async ({ page, browser }) => {
    const greek = await (await browser.newContext({ locale: "el-GR" })).newPage();
    await greek.goto(web.url);
    await expect(greek.locator("html")).toHaveAttribute("lang", "el");
    await expect(greek.getByRole("heading", { level: 1 })).toHaveText("Σύνδεση");
    await greek.context().close();

    await page.goto(web.url);
    const html = page.locator("html");
    await expect(html).toHaveAttribute("lang", "en");
    await expect(html).toHaveAttribute("data-theme", "dark");
    await page.getByRole("button", { name: "Ελληνικά" }).click();
    await page.getByRole("button", { name: "Ανοιχτά χρώματα" }).click();
    await page.reload();
    await expect(html).toHaveAttribute("lang", "el");
    await expect(html).toHaveAttribute("data-theme", "light");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Σύνδεση");
  });
});
