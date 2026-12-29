/**
 * The monitor of the models (plan §14 "Hardware and model monitor", §15): which model each server on this computer has in memory, how fast
 * each model was last called, and that nothing far away is asked. The page, the program, the kernel and the record are real.
 * stands in: the replay server, for a real model, which would cost money; and the other model servers are plain HTTP servers of the test on
 * 127.0.0.1 that speak the answers of Ollama and of a silent server.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import {
  closeServers,
  type FakeServer,
  OLLAMA,
  serve,
} from "../../../packages/router/test/support/server.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let ollama: FakeServer;
let silent: Server;
const origin = () => new URL(web.url).origin;

const PS = {
  models: [{ name: "qwen3:8b", size: 5_200_000_000, expires_at: "2026-12-27T10:05:00Z" }],
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  const shop = await Workshop.open();
  stage = Stage.in(shop);
  ollama = await serve({ ...OLLAMA("qwen3:8b", "sha256:aa"), "/api/ps": PS });
  silent = createServer(() => {
    // Never answers: the monitor gives up after a second.
  });
  await new Promise<void>((done) => silent.listen(0, "127.0.0.1", done));
  const { port } = silent.address() as AddressInfo;
  const replay = await shop.scene([says(text("Γεια."))]);
  shop.models({
    default: "replay/replay-model",
    providers: [
      {
        id: "replay",
        dialect: "openai",
        base_url: `${replay.url}/v1`,
        models: [{ id: "replay-model", context_window: 128_000, max_output_tokens: 4_096 }],
      },
      {
        id: "here",
        dialect: "openai",
        base_url: ollama.baseUrl,
        models: [{ id: "qwen3:8b", context_window: 8_192, max_output_tokens: 1_024 }],
      },
      {
        id: "hangs",
        dialect: "openai",
        base_url: `http://127.0.0.1:${port}/v1`,
        models: [{ id: "silent-model", context_window: 8_192, max_output_tokens: 1_024 }],
      },
      {
        id: "cloud",
        dialect: "openai",
        base_url: "https://models.example/v1",
        models: [
          {
            id: "big",
            max_output_tokens: 4_096,
            price: {
              input_per_mtok: 3,
              cached_input_per_mtok: 0.3,
              output_per_mtok: 15,
              as_of: "2026-12-01",
            },
          },
        ],
      },
    ],
  });
  // One call of the replay model, so that it has a last call of today. The run is started as the other pages' tests start theirs.
  const run = await stage.begins("Ένα βήμα");
  await expect
    .poll(async () => (await shop.at.system.call("run.get", { run_id: run })).state)
    .toMatch(/^(?:succeeded|partial)$/);
  web = await stage.web();
});

test.afterAll(async () => {
  await closeServers();
  silent.closeAllConnections();
  await new Promise((done) => silent.close(done));
  await stage.close();
});

/** The name of the monitor in either language, as the other pages' tests write it. */
const computer = /^This computer$|^Αυτός ο υπολογιστής$/;

/** The button stands at the foot of the side. A narrow page has its side behind the menu. */
async function pressComputer(page: Page): Promise<void> {
  const menu = page.getByRole("button", { name: /^Menu$|^Μενού$/ });
  const button = page.getByRole("button", { name: computer });
  await expect(menu.or(button).first()).toBeVisible();
  if (await menu.isVisible()) await menu.click();
  await button.click();
}

async function openMonitor(page: Page): Promise<void> {
  await signIn(page, origin(), await web.anotherCode());
  await pressComputer(page);
  await expect(page.getByRole("dialog", { name: computer })).toBeVisible();
}

test("says what each server on this computer has in memory, how fast each model was last, and asks no far server", async ({
  page,
}) => {
  await prefers(page.context(), { theme: "dark", language: "en" });
  await openMonitor(page);
  const dialog = page.getByRole("dialog", { name: computer });
  await expect(dialog.getByRole("heading", { name: "Models" })).toBeVisible();
  // The Ollama server says what is in memory: its name, its size and until when it stays.
  await expect(dialog.getByText(/^qwen3:8b · 4\.8 GB · until /)).toBeVisible();
  // The replay server lists its models only, so what is loaded is not known.
  await expect(dialog.getByText("which one is loaded is not known").first()).toBeVisible();
  // The model that was called has its first word and no speed, because its answer came in one piece.
  await expect(
    dialog.getByText(/^replay-model · first word .+ · not measured · .+ ago$/),
  ).toBeVisible();
  await expect(dialog.getByText("not measured today").first()).toBeVisible();
  // The silent server is said not to answer, and the far one is not asked.
  await expect(dialog.getByText("does not answer")).toBeVisible();
  await expect(dialog.getByText("not on this computer, so nobody asks it")).toBeVisible();
  // The Ollama server was asked for its list and for what is in memory, and nothing else.
  // The page asks again every two seconds, so the same two paths come many times: each one counts once.
  expect([...new Set(ollama.asked.map((line) => line.split(" ")[1]))].sort()).toEqual([
    "/api/ps",
    "/v1/models",
  ]);
  await isAccessible(page);
  await picture(page, "monitor-models-wide-dark-en", true);
});

test("is read again every two seconds while it is open, and asks nothing while the page is hidden", async ({
  page,
}) => {
  let asked = 0;
  let answered = 0;
  const isOurs = (url: string) => url.endsWith("/hardware/status");
  page.on("request", (one) => {
    if (isOurs(one.url())) asked += 1;
  });
  page.on("requestfinished", (one) => {
    if (isOurs(one.url())) answered += 1;
  });
  await prefers(page.context(), { theme: "light", language: "el" });
  // The clock of the page is ours, so a busy computer makes nothing slower: two seconds of it bring the next question, each time.
  await page.clock.install();
  await openMonitor(page);
  await expect.poll(() => asked).toBeGreaterThan(0);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1_000));
  for (let round = 0; round < 3; round += 1) {
    await expect.poll(() => answered).toBe(asked);
    // The page has to hear the answer before it counts the two seconds to the next question.
    await page.waitForTimeout(300);
    const before = asked;
    await page.clock.runFor(2_000);
    await expect.poll(() => asked, { timeout: 5_000 }).toBe(before + 1);
  }
  await page.clock.resume();
  // A hidden page stops asking: the page is shown as hidden, and no question leaves it.
  await page.evaluate(() => {
    // stands in: a window that the person has covered, because no browser under test can be covered on order.
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
  });
  await page.waitForTimeout(500);
  const until = asked;
  await page.waitForTimeout(5_000);
  expect(asked).toBe(until);
});

test("keeps the models readable at 320 pixels, in Greek and with the keys", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await prefers(page.context(), { theme: "dark", language: "el" });
  await openMonitor(page);
  const dialog = page.getByRole("dialog", { name: "Αυτός ο υπολογιστής" });
  await expect(dialog.getByRole("heading", { name: "Μοντέλα" })).toBeVisible();
  await isAccessible(page);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

test("reads and fits at 320, 390, 768 and 1440 pixels, in both themes and both languages", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signIn(page, origin(), await web.anotherCode());
  for (const width of [320, 390, 768, 1440]) {
    for (const theme of ["light", "dark"]) {
      for (const language of ["en", "el"]) {
        // The choices are kept in the page's storage, which the page reads when it loads again.
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate(
          (kept) => localStorage.setItem("layout", kept),
          JSON.stringify({ theme, language }),
        );
        await page.reload();
        await pressComputer(page);
        const dialog = page.getByRole("dialog", { name: computer });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByText("qwen3:8b", { exact: false }).first()).toBeVisible();
        await fitsIn(page);
        await isAccessible(page);
        await picture(page, `monitor-${width}-${theme}-${language}`, true);
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
      }
    }
  }
});
