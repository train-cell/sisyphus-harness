/**
 * The waterfall of one run (plan §15). A real run with no spans says that nothing is measured. The spans of the drawing come from a
 * fixture that the page is given (`page.route`). The spans of a real run are in `history-actions.spec.ts` and `history-large.spec.ts`.
 */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import {
  expect,
  fitsIn,
  isAccessible,
  picture,
  prefers,
  signIn,
  tabTo,
  test,
} from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;

const SPANS = [
  {
    span_id: "step-1",
    parent_span_id: null,
    name: "Διάβασε το αρχείο",
    start_ns: 0,
    end_ns: 120_000_000,
    status: "OK",
    attributes: {},
  },
  {
    span_id: "step-2",
    parent_span_id: "step-1",
    name: "Εκτέλεσε την εντολή",
    start_ns: 20_000_000,
    end_ns: 90_000_000,
    status: "ERROR",
    attributes: { exit: 1 },
  },
  {
    span_id: "step-3",
    parent_span_id: "step-gone",
    name: "Έγραψε την απάντηση",
    start_ns: 95_000_000,
    end_ns: 118_000_000,
    status: "OK",
    attributes: {},
  },
];

/** stands in: the answer about the spans of a run, so that a failed step and one without its parent are there each time. */
async function withSpans(page: Page, items: readonly object[] = SPANS): Promise<void> {
  // Every answer of the BFF is one envelope: the version, `ok`, the data and the revision.
  await page.route("**/api/v1/traces/**", (route) =>
    route.fulfill({ json: { v: 1, ok: true, data: { items }, revision: null } }),
  );
}

test("a run with no spans says that nothing is measured, and draws no picture", async ({
  page,
}) => {
  const runId = await stage.begins("Δοκίμασε τον καταρράκτη");
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  await expect(
    page
      .getByRole("main")
      .getByText(/Not measured|Δεν μετρήθηκε/)
      .first(),
  ).toBeVisible();
  await expect(page.getByRole("main").locator("svg rect")).toHaveCount(0);
});

test("the spans are drawn in time, a step that was not kept is said, and the zoom keys change the picture", async ({
  page,
}) => {
  await withSpans(page);
  const runId = await stage.begins("Ζωγράφισε τον καταρράκτη");
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const main = page.getByRole("main");
  await expect(main.locator("svg rect")).toHaveCount(3);
  await expect(main.getByRole("row")).toHaveCount(4);
  await expect(main.getByText(/no step above it|βήμα από πάνω/).first()).toBeVisible();

  const first = main.locator("svg rect").first();
  await expect(first).toHaveAttribute("width", "1000");
  await main.getByRole("toolbar").getByRole("button").first().focus();
  await page.keyboard.press("+");
  await expect(first).toHaveAttribute("width", "2000");
});

test("the page says who has asked for the run and through which channel, in both languages", async ({
  page,
  context,
}) => {
  const [first, ...rest] = SPANS;
  const attributes = { origin_id: "user", surface: "whatsapp", project_id: "proj-a" };
  await withSpans(page, [{ ...first, name: "harness.turn", attributes }, ...rest]);
  const runId = await stage.begins("Έλα από το τηλέφωνο");
  await prefers(context, { language: "en" });
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const main = page.getByRole("main");
  await expect(main.getByText("Asked for by you, in WhatsApp.")).toBeVisible();
  await isAccessible(page);
  await prefers(context, { language: "el" });
  await page.reload();
  await expect(main.getByText("Το ζήτησες εσύ, στο WhatsApp.")).toBeVisible();
});

test("of a run with very many steps the first are drawn, and the page says how many there are", async ({
  page,
}) => {
  const many = Array.from({ length: 5_001 }, (_, at) => ({
    ...{ span_id: `many-${at}`, parent_span_id: null, name: "Βήμα", status: "OK", attributes: {} },
    ...{ start_ns: at * 1_000_000, end_ns: at * 1_000_000 + 500_000 },
  }));
  await withSpans(page, many);
  const runId = await stage.begins("Κάνε πάρα πολλά βήματα");
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const main = page.getByRole("main");
  await expect(main.getByText(/^These are the first 5,000 of 5,001 steps\./)).toBeVisible();
  await expect(main.locator("svg rect")).toHaveCount(5_000);
  await expect(main.getByText(/^The run took/)).toHaveCount(0);
});

test("a run that still goes on says so, and its spans are read again", async ({ page }) => {
  await withSpans(page);
  const runId = await stage.begins("Κράτα τον καταρράκτη ζωντανό");
  // stands in: a run that has not ended while the test looks.
  await page.route(`**/api/v1/runs/${runId}`, (route) =>
    route.fulfill({
      json: { v: 1, ok: true, data: { run: { state: "running" } }, revision: null },
    }),
  );
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  await expect(
    page
      .getByRole("main")
      .getByText(/still goes on|συνεχίζεται/)
      .first(),
  ).toBeVisible();
});

test("a run that has ended is not read again, and one that ends is read until its last steps are there", async ({
  page,
}) => {
  let state = "running";
  let asked = 0;
  await withSpans(page, SPANS.slice(0, 2));
  page.on("request", (request) => {
    if (request.url().includes("/api/v1/traces/")) asked += 1;
  });
  const runId = await stage.begins("Τελείωσε τον καταρράκτη");
  // stands in: the state of the run, so that the test says when it ends.
  await page.route(`**/api/v1/runs/${runId}`, (route) =>
    route.fulfill({ json: { v: 1, ok: true, data: { run: { state } }, revision: null } }),
  );
  await page.clock.install();
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const main = page.getByRole("main");
  const goesOn = main.getByText(/still goes on/).first();
  await expect(goesOn).toBeVisible();
  const first = asked;
  await page.clock.runFor(2_500);
  await expect.poll(() => asked).toBeGreaterThan(first);
  state = "succeeded";
  await page.clock.runFor(2_500);
  await expect(goesOn).toBeHidden();
  await expect(main.locator("svg rect")).toHaveCount(2);
  // The program of a run writes its last step when the run has ended already.
  await withSpans(page);
  await page.clock.runFor(20_000);
  await expect(main.locator("svg rect")).toHaveCount(3);
  await page.waitForLoadState("networkidle");
  const last = asked;
  await page.clock.runFor(60_000);
  await page.waitForLoadState("networkidle");
  expect(asked).toBe(last);
});

test("a click on a bar opens the details of its step in the table, and the keys do the same there", async ({
  page,
}) => {
  await withSpans(page);
  const runId = await stage.begins("Δείξε ένα βήμα");
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const main = page.getByRole("main");
  const detailsOf = (name: string) => main.getByRole("rowheader", { name }).locator("details");
  // The bar is wide, and others may lie on its middle.
  await main.locator("svg rect").nth(1).click();
  const failed = detailsOf("Εκτέλεσε την εντολή");
  await expect(failed).toHaveAttribute("open", "");
  await expect(failed.getByText('"exit": 1')).toBeInViewport();
  await expect(failed.locator("summary")).toBeFocused();

  await detailsOf("Διάβασε το αρχείο").locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(detailsOf("Διάβασε το αρχείο")).toHaveAttribute("open", "");
  await expect(failed).not.toHaveAttribute("open", "");
  await page.keyboard.press("Enter");
  await expect(main.locator("details[open]")).toHaveCount(0);
});

const SIZES = [
  { width: 320, theme: "dark", language: "en" },
  { width: 390, theme: "light", language: "el" },
  { width: 768, theme: "light", language: "en" },
  { width: 1440, theme: "dark", language: "el" },
] as const;

test("the waterfall fits and is accessible at every size", async ({ browser }) => {
  const runId = await stage.begins("Φτιάξε τον καταρράκτη για όλα τα μεγέθη");
  for (const { width, theme, language } of SIZES) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await withSpans(page);
    await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
    await expect(page.getByRole("main").locator("svg rect").first()).toBeVisible();
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `waterfall-${width}-${theme}-${language}`, true);
    await context.close();
  }
});

test("the table of the spans is a named place that the keys reach, and says that it goes on to the side when it does", async ({
  browser,
}) => {
  const runId = await stage.begins("Ένα βήμα για τον πίνακα");
  const sizes = [
    { width: 320, theme: "dark", language: "en", narrow: true },
    { width: 390, theme: "light", language: "el", narrow: true },
    { width: 1440, theme: "light", language: "en", narrow: false },
  ] as const;
  for (const { width, theme, language, narrow } of sizes) {
    const context = await browser.newContext();
    await prefers(context, { theme, language });
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await withSpans(page);
    await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
    const main = page.getByRole("main");
    const table = main.getByRole("region", {
      name: /^(?:Table of the spans|Πίνακας των βημάτων)$/,
    });
    await expect(table).toBeVisible();
    await tabTo(page, table);
    const sign = main.getByText(
      /^(?:The table goes on to the side|Ο πίνακας συνεχίζεται στο πλάι)/,
    );
    if (narrow) {
      await expect(sign).toBeVisible();
      // The table is cut in its box here, and the keys move it to the side.
      const before = await table.evaluate((box) => box.scrollLeft);
      // The arrow keys move a box that scrolls sideways; End would move it up and down.
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => table.evaluate((box) => box.scrollLeft)).toBeGreaterThan(before);
    } else {
      await expect(sign).toBeHidden();
    }
    await fitsIn(page);
    await isAccessible(page);
    await picture(page, `waterfall-table-${width}-${theme}-${language}`);
    await context.close();
  }
});

test("the waterfall leads to the monitor of this computer, and the page may stay open when everything ends", async ({
  page,
}) => {
  const runId = await stage.begins("Ένα βήμα για το μόνιτορ");
  await signIn(page, `${origin()}/history/trace/${runId}`, await web.anotherCode());
  const name = /^(?:This computer|Αυτός ο υπολογιστής)$/;
  await page.getByRole("main").getByRole("button", { name }).click();
  // It stays open: the stage closes with a monitor that asks, and with a run that has only begun.
  await expect(page.getByRole("dialog", { name })).toBeVisible();
});
