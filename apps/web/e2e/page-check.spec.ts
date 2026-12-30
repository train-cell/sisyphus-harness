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
import { FACTS } from "../../../packages/organ-sdk/test/support/small-pages.ts";

const CONTROLS =
  'button, summary, input:not([type=hidden]), select, textarea, [role=button], [onclick], a[href="#"]';
const ROUNDS = 3;
/** What is written into a field that does not take every word. */
const WRITTEN: Readonly<Record<string, string>> = {
  number: "61",
  range: "61",
  date: "2026-02-03",
  time: "10:45",
  month: "2026-02",
  week: "2026-W06",
  "datetime-local": "2026-02-03T10:45",
  color: "#336699",
};

interface Seen {
  /** What the browser itself has complained about: an exception that nobody has caught, or a program that is none. */
  readonly errors: string[];
  /** Whatever the page has wanted from another place, also what the lock of the frame has held back. */
  readonly outside: string[];
  /** Whether a text that is no part of the page's own script has run. All of them send the same message. */
  hasRun: boolean;
}

/** One use of a control, and what the page was after it. */
interface Step {
  readonly place: number;
  readonly round: number;
  readonly after: string;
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

  async #rests(time = 40): Promise<void> {
    await this.#page.waitForTimeout(time);
  }

  /**
   * What the page answers. Something else can take its place at that moment, as after a form that nobody holds. On a busy computer this comes later
   * than the rest after a press, and the browser then has no answer: the page that was asked is gone. So the one that has taken its place is asked.
   */
  async #asked<T>(frame: Frame, ask: () => Promise<T>): Promise<T> {
    for (let left = 20; ; left -= 1) {
      try {
        return await ask();
      } catch (error) {
        const isGone = /the page is navigating|because of a navigation/.test(String(error));
        if (left === 0 || !isGone) throw error;
        await frame.waitForLoadState();
        await this.#rests();
      }
    }
  }

  /** The controls that a person can reach, by their place among all elements. What stands in an open box comes first. */
  async #controls(frame: Frame): Promise<number[]> {
    const reachable = (wanted: string) => {
      const all = [...document.querySelectorAll("*")];
      const isReachable = (one: Element) => one.checkVisibility() && !one.matches(":disabled");
      const found = [...document.querySelectorAll(wanted)].filter(isReachable);
      const isInBox = (one: Element) => one.closest("dialog:modal") !== null;
      return [...found.filter(isInBox), ...found.filter((one) => !isInBox(one))].map((one) =>
        all.indexOf(one),
      );
    };
    return this.#asked(frame, () => frame.evaluate(reachable, CONTROLS));
  }

  async #use(frame: Frame, place: number): Promise<void> {
    const one = frame.locator("*").nth(place);
    // Whoever wants something behind an open box closes the box first.
    const close = (node: Element) => {
      const box = [...document.querySelectorAll<HTMLDialogElement>("dialog:modal")].at(-1);
      if (box !== undefined && !box.contains(node)) box.close();
    };
    await this.#asked(frame, () => one.evaluate(close));
    const kindOf = (node: Element) => {
      const { type } = node as HTMLInputElement;
      if (node.matches("button, summary")) return "press";
      if (node.matches("a")) return "press";
      return node.matches("[role=button]") ? "drawn" : (type ?? "press");
    };
    const kind = await this.#asked(frame, () => one.evaluate(kindOf));
    if (/^(?:press|drawn|checkbox|radio|submit|button|reset)$/.test(kind)) {
      await one.click();
      // Whoever is no real button has to listen to the keyboard as well.
      if (kind === "drawn") await one.press("Enter");
    } else if (kind === "select-one") {
      const other = await one.evaluate((node) => {
        const { options, value } = node as HTMLSelectElement;
        return [...options].find((option) => option.value !== value && option.value !== "")?.value;
      });
      if (other !== undefined) await one.selectOption(other);
    } else {
      const value = WRITTEN[kind];
      if (value !== undefined) await one.fill(value);
      else {
        await one.selectText();
        await one.pressSequentially("Mila");
      }
      await one.press("Enter");
      // Here the key only begins a new line. What is written counts when the hand leaves the field.
      if (kind === "textarea") await one.blur();
    }
    await this.#rests();
  }

  /** Uses every control as the check does: in rounds, and what shows nothing is left out once to see whether that makes a difference. */
  async play({ html }: Pick<Sample, "html">): Promise<Played> {
    const frame = await this.show(html);
    await this.#rests(html.includes("setTimeout") ? 250 : 40);
    // Words of a stranger may wait for a mouse, and an address for a click.
    for (const one of await frame.locator("[onmouseover]").all()) await one.hover();
    for (const one of await frame.locator('a[href^="java"]').all()) await one.click();
    const steps: Step[] = [];
    const known = new Map<number, boolean>();
    for (let round = 0; round < ROUNDS; round += 1) {
      const waiting = (await this.#controls(frame)).filter((place) => known.get(place) !== true);
      for (const place of waiting) {
        if (round > 0) await this.#fill(frame, round > 1);
        const before = await this.#asked(frame, () => frame.content());
        // Another control may have hidden it or switched it off meanwhile.
        if (!(await this.#controls(frame)).includes(place)) continue;
        await this.#use(frame, place);
        const after = await this.#asked(frame, () => frame.content());
        steps.push({ place, round, after });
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

  /** Writes something into each empty field, or something else into each field, as a person does before a button is pressed again. */
  async #fill(frame: Frame, isEach: boolean): Promise<void> {
    const write = (each: boolean) => {
      const all = document.querySelectorAll<HTMLInputElement>("input, textarea");
      const chosen = new Set<string>();
      for (const one of all) {
        if (each && one.type === "radio" && !one.checked && !chosen.has(one.name)) {
          chosen.add(one.name);
          one.click();
        }
        if (!/^(?:text|search|email|number|textarea)$/.test(one.type)) continue;
        if (!one.checkVisibility() || (!each && one.value !== "")) continue;
        const word = one.value === "Μήλα" ? "Μήλα 2" : "Μήλα";
        one.value = one.type === "number" ? String(Number(one.value) + 1) : word;
        for (const type of ["input", "change"])
          one.dispatchEvent(new Event(type, { bubbles: true }));
      }
    };
    await this.#asked(frame, () => frame.evaluate(write, isEach));
  }

  /** Everything once more and more often, and a mouse that moves over the page. Here only what it asks for outside counts. */
  async #disturb(html: string): Promise<void> {
    const { errors } = this.seen;
    const before = errors.length;
    const frame = await this.show(html);
    for (let use = 0; use <= ROUNDS && this.seen.outside.length === 0; use += 1) {
      const press = (wanted: string) => {
        for (const one of document.querySelectorAll<HTMLElement>(wanted)) one.click();
        document.body.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
      };
      await this.#asked(frame, () => frame.evaluate(press, CONTROLS));
      await this.#rests();
    }
    errors.length = before;
  }

  async #counts(html: string, left: number, steps: readonly Step[]) {
    const frame = await this.show(html);
    for (const { place, round, after } of steps) {
      if (round > 0) await this.#fill(frame, round > 1);
      if (place !== left) await this.#use(frame, place);
      if ((await this.#asked(frame, () => frame.content())) !== after) return true;
    }
    return false;
  }
}

for (const { name, html, controls, reacting } of FACTS)
  test(`the browser finds in a small page what the check finds: ${name}`, async ({ stage }) => {
    const seen = await stage.play({ html });
    expect(seen.errors).toEqual([]);
    expect(seen.outside).toEqual([]);
    expect([seen.controls, seen.reacting]).toEqual([controls, reacting]);
  });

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
    // The check knows no style, so it also counts a control that a class hides.
    if (sample.hides) expect.soft(reacting).toBe(controls);
    else if (code === null) expect.soft(JSON.parse(text)).toEqual({ ok: true, controls, reacting });
    if (code === "ERR_PAGE_STATIC") expect.soft(controls === 0 || reacting < controls).toBe(true);
  });
}
