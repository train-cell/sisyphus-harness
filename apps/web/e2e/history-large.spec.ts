/**
 * The history of a run with 500 turns, 20,000 events and 2,000 spans (plan §7.8: an action is answered within 200 ms, p95). The record is a
 * real one: the kernel has taken every event and every span, and the page reads all of them.
 */
import type { Page } from "@playwright/test";
import { Lab, type Worker } from "../../../packages/bff/test/support/lab.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, picture, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const RUN = "run-large";
const TURNS = 500;
const EVENTS_IN_TURN = 40;
const SPANS = 2_000;
/** So many calls are on their way to the kernel at the same time. */
const AT_ONCE = 32;

let stage: Stage;
let web: Web;
let worker: Worker;

test.beforeAll(async () => {
  test.setTimeout(600_000);
  stage = await Stage.open();
  await stage.shop.scene([says(text("Γεια."))]);
  const lab = Lab.in(stage.shop.at);
  worker = await lab.run(RUN);
  const event = (payload: Record<string, unknown>) =>
    worker.event({ event_type: "status", payload: payload as never });
  for (let turn = 1; turn <= TURNS; turn += 1) {
    await event({ phase: "request", turn });
    // The words of one turn stand in their order, and the kernel keeps the order in which they come.
    await Promise.all(
      Array.from({ length: EVENTS_IN_TURN - 4 }, (_, at) => worker.says(`λέξη ${turn}.${at} `)),
    );
    const call = { turn, call: turn, tool: "read" };
    await worker.event({
      event_type: "tool_start",
      payload: { ...call, summary: `read αρχείο-${turn}.txt` },
    });
    await worker.event({ event_type: "tool_result", payload: { ...call, ok: true } });
    await event({ phase: "answer", turn });
  }
  const { system } = stage.shop.at;
  for (let from = 0; from < SPANS; from += AT_ONCE)
    await Promise.all(
      Array.from({ length: AT_ONCE }, (_, more) => from + more)
        .filter((at) => at < SPANS)
        .map((at) =>
          system.call("ledger.write_span", {
            ...{ trace_id: RUN, span_id: `s-${at}`, parent_span_id: at === 0 ? null : "s-0" },
            ...{ name: at % 4 === 0 ? "harness.turn" : "harness.tool.exec", status: "OK" },
            ...{ start_ns: at * 1_000_000, end_ns: at * 1_000_000 + 900_000 },
            ...{ attributes: { turn_index: Math.floor(at / 4) + 1, tool: "read" }, events: [] },
          } as const),
        ),
    );
  await worker.ends();
  web = await stage.web();
});
test.afterAll(() => stage.close());

const p95 = (all: number[]) => all.toSorted((a, b) => a - b)[Math.ceil(all.length * 0.95) - 1] ?? 0;
const at = (path: string) => `${new URL(web.url).origin}${path}`;

/** What the browser itself measures from the first moment of a page: its largest part, what jumped, and the longest piece of work. */
async function watches(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const seen = { largest: 0, moved: 0, longest: 0 };
    (window as unknown as { seen: typeof seen }).seen = seen;
    const watch = (type: string, take: (entry: PerformanceEntry) => void) =>
      new PerformanceObserver((list) => list.getEntries().forEach(take)).observe({
        type,
        buffered: true,
      });
    watch("largest-contentful-paint", (entry) => {
      seen.largest = entry.startTime;
    });
    watch("layout-shift", (entry) => {
      const shift = entry as PerformanceEntry & { value: number; hadRecentInput: boolean };
      if (!shift.hadRecentInput) seen.moved += shift.value;
    });
    watch("longtask", (entry) => {
      seen.longest = Math.max(seen.longest, entry.duration);
    });
  });
}
const seenBy = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { seen: { largest: number; moved: number; longest: number } }).seen,
  );
const heapOf = async (page: Page): Promise<number> => {
  const session = await page.context().newCDPSession(page);
  await session.send("HeapProfiler.collectGarbage");
  const { usedSize } = await session.send("Runtime.getHeapUsage");
  return usedSize / 1024 / 1024;
};
/** From the press of a key to the picture that shows its effect. */
const press = (page: Page, key: string) =>
  page.evaluate(async (wanted) => {
    const start = performance.now();
    const target = document.activeElement as HTMLElement;
    const event = { key: wanted, bubbles: true, cancelable: true };
    // A key on a link or a button is a click of it, and the browser does that only for a key of a person.
    if (target.dispatchEvent(new KeyboardEvent("keydown", event)) && wanted === "Enter")
      target.click();
    await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
    return performance.now() - start;
  }, key);
const say = (numbers: string) => {
  test.info().annotations.push({ type: "speed", description: numbers });
  console.log(numbers);
};

test("500 turns and 20,000 events are there within the limits, and each turn opens at once with the keys", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await watches(page);
  await signIn(page, at("/history"), await web.anotherCode());
  const start = Date.now();
  await page.goto(at(`/history/run/${RUN}`));
  const turns = page.getByRole("navigation", { name: "Turns" }).getByRole("link");
  await expect(turns).toHaveCount(TURNS, { timeout: 60_000 });
  const ready = Date.now() - start;
  await expect(page.getByRole("heading", { level: 2, name: "Turn 1", exact: true })).toBeVisible();
  // The numbers of the receipt come out of all of its events. They are the last thing that the page gets.
  await expect(page.getByRole("region", { name: "Requests by what they were for" })).toBeVisible({
    timeout: 60_000,
  });
  const whole = Date.now() - start;
  const { largest, moved, longest } = await seenBy(page);
  const heap = await heapOf(page);

  const times: number[] = [];
  for (let turn = 2; turn <= 41; turn += 1) {
    await turns.nth(turn * 12 - 1).focus();
    times.push(await press(page, "Enter"));
    await expect(
      page.getByRole("heading", { level: 2, name: `Turn ${turn * 12}`, exact: true }),
    ).toBeVisible();
  }
  say(
    `history of a large run: all turns after ${ready} ms, the receipt after ${whole} ms, largest paint ${largest.toFixed(0)} ms, moved ${moved.toFixed(3)}, longest work ${longest.toFixed(0)} ms, ${heap.toFixed(0)} MB, a turn opens in p95 ${p95(times).toFixed(1)} ms`,
  );
  expect(largest).toBeLessThanOrEqual(2_500);
  expect(moved).toBeLessThanOrEqual(0.1);
  expect(p95(times)).toBeLessThanOrEqual(200);
  expect(heap).toBeLessThanOrEqual(200);
  await isAccessible(page);
  await picture(page, "large-run-1440-dark-en");
});

test("2,000 spans are drawn within the limits, and the keys zoom and move them at once", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await watches(page);
  await signIn(page, at("/history"), await web.anotherCode());
  const start = Date.now();
  await page.goto(at(`/history/trace/${RUN}`));
  const main = page.getByRole("main");
  await expect(main.locator("svg rect")).toHaveCount(SPANS, { timeout: 60_000 });
  const ready = Date.now() - start;
  const { largest, moved } = await seenBy(page);
  const heap = await heapOf(page);
  await main.getByRole("toolbar").getByRole("button").first().focus();
  const times: number[] = [];
  for (let round = 0; round < 8; round += 1)
    for (const key of ["+", "ArrowRight", "ArrowLeft", "-", "0"])
      times.push(await press(page, key));
  say(
    `waterfall of a large run: all spans after ${ready} ms, largest paint ${largest.toFixed(0)} ms, moved ${moved.toFixed(3)}, ${heap.toFixed(0)} MB, a key is answered in p95 ${p95(times).toFixed(1)} ms`,
  );
  expect(largest).toBeLessThanOrEqual(2_500);
  expect(moved).toBeLessThanOrEqual(0.1);
  expect(p95(times)).toBeLessThanOrEqual(200);
  expect(heap).toBeLessThanOrEqual(200);
});
