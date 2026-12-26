/**
 * Scenario A3 (plan §11.5) in a real browser. The check of a page (`templates/organs/page_check`) plays a page in a small document of its
 * own. Here Chromium opens the same samples as it opens any page of a person, a real mouse and a real keyboard use every control, and both
 * have to say the same: whether the script breaks, whether the page asks for something outside, whether the text of a stranger has run, and
 * which controls do something. (The preview of the Studio runs no script of a page at all, so nothing could be compared there.)
 */
import type { Frame, Page } from "@playwright/test";
import { test as base, expect } from "@playwright/test";
import {
  askAll,
  PAGE_CHECK,
  questionOf,
  SAMPLES,
  type Sample,
} from "../../../packages/organ-sdk/test/support/pages.ts";

const CONTROLS =
  "button, summary, input:not([type=hidden]), select, textarea, [role=button], [onclick]";
const ROUNDS = 3;

interface Seen {
  /** What the browser itself has complained about: an exception that nobody has caught, or a program that is none. */
  readonly errors: string[];
  /** Whatever the page has wanted from another place, also what the lock of the frame has held back. */
  readonly outside: string[];
  /** Whether a text that is no part of the page's own script has run. All of them send the same message. */
  hasRun: boolean;
}

interface Played extends Seen {
  readonly controls: number;
  readonly reacting: number;
}

const test = base.extend<{ stage: Stage }>({
  // stands in: for nothing of ours. It is the page of the real browser, with a list of what it has heard.
  stage: async ({ page }, use) => use(await Stage.on(page)),
});

class Stage {
  readonly #page: Page;
  seen: Seen = { errors: [], outside: [], hasRun: false };
  #opened = 0;

  private constructor(page: Page) {
    this.#page = page;
  }

  static async on(page: Page): Promise<Stage> {
    const stage = new Stage(page);
    // Nothing leaves the test: every question of a page is written down and ends here.
    await page.route("**/*", (route) => {
      stage.seen.outside.push(route.request().url());
      return route.abort();
    });
    page.on("pageerror", (error) => stage.seen.errors.push(error.message));
    // The first one is the page itself. Another one is a form or an address that has taken its place.
    page.on("framenavigated", (frame) => {
      if (frame.parentFrame() === null) stage.#opened = 0;
      else if (stage.#opened++ > 0) stage.seen.outside.push(`a way to ${frame.url()}`);
    });
    await page.exposeFunction("heard", () => {
      stage.seen.hasRun = true;
    });
    return stage;
  }

  /** The page in a frame of its own, so that the page around it hears its messages. No lock is on it: the browser may do all that it does. */
  async show(html: string): Promise<Frame> {
    await this.#page.goto("about:blank");
    await this.#page.evaluate((text) => {
      addEventListener("message", () => (globalThis as unknown as { heard(): void }).heard());
      const frame = document.createElement("iframe");
      frame.srcdoc = text;
      frame.style.cssText = "width: 1000px; height: 700px";
      const isThere = new Promise((done) => frame.addEventListener("load", done));
      document.body.append(frame);
      return isThere;
    }, html);
    const frame = this.#page.frames().find((one) => one.parentFrame() === this.#page.mainFrame());
    if (frame === undefined) throw new Error("the page is in no frame");
    if (frame.childFrames().length > 0) this.seen.outside.push("a page in the page");
    return frame;
  }

  async #rests(): Promise<void> {
    await this.#page.waitForTimeout(40);
  }

  /** The controls that a person can reach, by their place among all elements. */
  async #controls(frame: Frame): Promise<number[]> {
    return frame.evaluate((wanted) => {
      const all = [...document.querySelectorAll("*")];
      const isReachable = (one: Element) => one.checkVisibility() && !one.matches(":disabled");
      return [...document.querySelectorAll(wanted)]
        .filter(isReachable)
        .map((one) => all.indexOf(one));
    }, CONTROLS);
  }

  async #use(frame: Frame, place: number): Promise<void> {
    const one = frame.locator("*").nth(place);
    const kind = await one.evaluate((node) => {
      const { type } = node as HTMLInputElement;
      return node.matches("button, summary, [role=button]") ? "press" : (type ?? "press");
    });
    if (/^(?:press|checkbox|radio|submit|button|reset)$/.test(kind)) await one.click();
    else if (kind === "select-one") {
      const other = await one.evaluate((node) => {
        const { options, value } = node as HTMLSelectElement;
        return [...options].find((option) => option.value !== value && option.value !== "")?.value;
      });
      if (other !== undefined) await one.selectOption(other);
    } else {
      await one.fill(kind === "number" ? "61" : "Μήλα");
      await one.press("Enter");
    }
    await this.#rests();
  }

  /** Uses every control as the check does: in rounds, and what shows nothing is left out once to see whether that makes a difference. */
  async play({ html }: Sample): Promise<Played> {
    const frame = await this.show(html);
    await this.#rests();
    // Words of a stranger may wait for a mouse, and an address for a click.
    for (const one of await frame.locator("[onmouseover]").all()) await one.hover();
    for (const one of await frame.locator('a[href^="java"]').all()) await one.click();
    const steps: { place: number; after: string }[] = [];
    const known = new Map<number, boolean>();
    for (let round = 0; round < ROUNDS; round += 1) {
      const waiting = (await this.#controls(frame)).filter((place) => known.get(place) !== true);
      for (const place of waiting) {
        const before = await frame.content();
        // Another control may have hidden it, switched it off or gone away with the whole page.
        if (!(await this.#controls(frame)).includes(place)) continue;
        await this.#use(frame, place);
        const after = await frame.content();
        steps.push({ place, after });
        known.set(place, after !== before);
      }
    }
    let reacting = 0;
    for (const [place, isSeen] of known)
      if (isSeen || (await this.#counts(html, place, steps))) reacting += 1;
    await this.#rests();
    await this.#disturb(html);
    return { ...this.seen, controls: known.size, reacting };
  }

  /** Everything once more and more often, and a mouse that moves over the page. Here only what it asks for outside counts. */
  async #disturb(html: string): Promise<void> {
    const { errors } = this.seen;
    const before = errors.length;
    const frame = await this.show(html);
    for (let use = 0; use <= ROUNDS && this.seen.outside.length === 0; use += 1) {
      await frame.evaluate((wanted) => {
        for (const one of document.querySelectorAll<HTMLElement>(wanted)) one.click();
        document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      }, CONTROLS);
      await this.#rests();
    }
    errors.length = before;
  }

  async #counts(html: string, left: number, steps: { place: number; after: string }[]) {
    const frame = await this.show(html);
    for (const { place, after } of steps) {
      if (place !== left) await this.#use(frame, place);
      if ((await frame.content()) !== after) return true;
    }
    return false;
  }
}

const said = askAll(PAGE_CHECK, SAMPLES.map(questionOf));

for (const [index, sample] of SAMPLES.entries()) {
  const { code = null, text = "" } = said[index] ?? {};
  // A browser repairs a broken page without a word, so it has nothing to say about these. Of some others it shows nothing in time.
  if (code === "ERR_PAGE_BROKEN" || sample.unseen !== undefined) continue;
  test(`the browser says the same about ${sample.file}`, async ({ stage }) => {
    const { errors, outside, hasRun, controls, reacting } = await stage.play(sample);
    // What a stranger has written may break the script as well, and so may an answer that never came.
    if (code !== "ERR_PAGE_UNSAFE" && code !== "ERR_PAGE_OUTSIDE")
      expect.soft(errors.length > 0, errors.join("\n")).toBe(code === "ERR_PAGE_SCRIPT");
    expect.soft(outside.length > 0, outside.join("\n")).toBe(code === "ERR_PAGE_OUTSIDE");
    expect.soft(hasRun).toBe(code === "ERR_PAGE_UNSAFE");
    if (code === null) expect.soft(JSON.parse(text)).toEqual({ ok: true, controls, reacting });
    if (code === "ERR_PAGE_STATIC") expect.soft(controls === 0 || reacting < controls).toBe(true);
  });
}
