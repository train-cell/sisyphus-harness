/** The map of the notes (plan §14) through the real command, kernel and memory program: the layers, the table in words, the keyboard,
 * the looks, and with 2,001 notes the first draw, the frames while it moves, and the note that does not fit. */
import type { Page } from "@playwright/test";
import { projectIdOf, writeNote } from "../../../packages/cli/test/support/notes.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** The search makes the memory program read the files, so that the map (the index) has them. */
async function readFiles(page: Page, origin: string, project: string): Promise<void> {
  const token = await page.evaluate(() => localStorage.getItem("token") ?? "");
  const looked = await page.request.get(
    `${origin}/api/v1/memory/search?${new URLSearchParams({ project_id: project, q: "Nightjar", mode: "keyword", limit: "5" })}`,
    { headers: { "x-csrf-token": token } },
  );
  expect(looked.status()).toBe(200);
}

const map = (page: Page) => page.getByRole("img", { name: /^(?:Map of|Χάρτης)/ });

test.describe("the map of the notes", () => {
  let stage: Stage;
  let web: Web;
  let project = "";

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    project = await projectIdOf(stage.shop);
    await writeNote(stage.shop, {
      rel: "10_episodic/dyn.md",
      title: "Θύρα του API",
      body: "Η θύρα του API είναι 8080.",
      project,
    });
    await writeNote(stage.shop, {
      rel: "20_semantic/plan.md",
      title: "Launch plan",
      body: "The codename is Nightjar.",
      head: ["probation: yes"],
      project,
    });
    await writeNote(stage.shop, {
      rel: "30_procedural/deploy.md",
      title: "Deploy steps",
      body: "Run the deploy script.",
      project,
    });
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("the notes stand in the column of their layer, and the table names them and reads one", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const origin = new URL(web.url).origin;
    await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
    await readFiles(page, origin, project);
    await page.goto(`${origin}/learn/memory/map`);
    await expect(map(page)).toHaveAccessibleName(
      "Map of 3 notes, by layer. The arrow keys move it, plus and minus zoom, and zero shows all.",
    );
    await expect(page.getByRole("table", { name: "The notes as a table" })).toContainText(
      "Semantic: facts",
    );
    await page.getByRole("button", { name: "Launch plan" }).click();
    const chosen = page.getByRole("region", { name: "The note you chose" });
    await expect(chosen).toContainText("The codename is Nightjar.");
    await expect(chosen.getByText("Waits for your yes")).toBeVisible();
  });

  test("the keyboard zooms the map, and zero shows all again", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    const origin = new URL(web.url).origin;
    await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
    await readFiles(page, origin, project);
    await page.goto(`${origin}/learn/memory/map`);
    const canvas = map(page);
    await canvas.focus();
    const zoom = async () => Number(await canvas.getAttribute("data-zoom"));
    const first = await zoom();
    await page.keyboard.press("+");
    await expect.poll(zoom).toBeGreaterThan(first);
    await page.keyboard.press("0");
    await expect.poll(zoom).toBe(first);
  });

  for (const [size, [width, height]] of Object.entries({
    narrow: [320, 800],
    phone: [390, 844],
    middle: [768, 1024],
    wide: [1440, 900],
  } as const))
    for (const [theme, language] of [
      ["dark", "el"],
      ["light", "en"],
      ["dark", "en"],
      ["light", "el"],
    ] as const)
      test(`stands at ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        const origin = new URL(web.url).origin;
        await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
        await readFiles(page, origin, project);
        await page.goto(`${origin}/learn/memory/map`);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await expect(map(page)).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `memory-map-${size}-${theme}-${language}`, true);
      });
});

test.describe("the map of two thousand notes", () => {
  test.setTimeout(420_000);
  let stage: Stage;
  let web: Web;
  let project = "";

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    project = await projectIdOf(stage.shop);
    // Two thousand and one notes: one more than the map gives, so that the page has to say what did not fit.
    for (let i = 0; i < 2001; i++) {
      const layer = ["00_working", "10_episodic", "20_semantic", "30_procedural"][i % 4];
      await writeNote(stage.shop, {
        rel: `${layer}/note-${String(i).padStart(4, "0")}.md`,
        title: `Note ${i}`,
        body: `Body of note ${i}. Nightjar.`,
        project,
      });
    }
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("the first draw is under a second, the frames stay at 30 a second while it moves, and the note that did not fit is said", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const origin = new URL(web.url).origin;
    await signIn(page, `${origin}/learn/memory`, await web.anotherCode());
    await readFiles(page, origin, project);
    await page.goto(`${origin}/learn/memory/map`);
    const canvas = map(page);
    await expect(canvas).toHaveAttribute("data-first-draw-ms", /^\d+$/, { timeout: 60_000 });
    const firstDrawMs = Number(await canvas.getAttribute("data-first-draw-ms"));
    await expect(page.getByText(/did not fit on the map/)).toBeVisible();

    await canvas.focus();
    const measuring = page.evaluate(
      () =>
        new Promise<number>((done) => {
          let frames = 0;
          const started = performance.now();
          const tick = () => {
            frames += 1;
            if (performance.now() - started < 2000) requestAnimationFrame(tick);
            else done(frames / ((performance.now() - started) / 1000));
          };
          requestAnimationFrame(tick);
        }),
    );
    for (let i = 0; i < 60; i++) {
      await page.keyboard.press(i % 2 === 0 ? "ArrowLeft" : "ArrowRight");
      await page.waitForTimeout(25);
    }
    const framesPerSecond = await measuring;
    // The measures are printed, so that the trace takes them from the log of the run.
    console.log(
      `map-measures ${JSON.stringify({ notes: 2001, shown: 2000, firstDrawMs, framesPerSecond: Math.round(framesPerSecond) })}`,
    );
    expect(firstDrawMs).toBeLessThan(1000);
    expect(framesPerSecond).toBeGreaterThanOrEqual(30);
  });
});
