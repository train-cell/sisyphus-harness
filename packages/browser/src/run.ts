/**
 * One run of the browser (plan H9, Appendix B): a Chromium of its own without a window, in its own sandbox, with an empty profile that is
 * never on the disk, and with one door to the network (`door.ts`). It has no other way out: no name is resolved by it, no connection goes
 * past the door, and what works without a connection is off. A download is refused, a dialog is dismissed, a second window is closed. What a
 * page says is data of a stranger, and it is handed on as data, never as an order.
 *
 * Playwright's `route` stays out of this: with it Playwright answers for a site whether another site may send it a request.
 */
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { BrowserContext, CDPSession, Page, Response } from "playwright-core";
import { Door, type DoorOptions, MARK, placeOf, type Refusal } from "./door.ts";
import { decide } from "./policy.ts";
import { endPrograms } from "./programs.ts";

/** The sizes of the screenshots: a phone, a tablet and a desktop. */
export const SIZES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
} as const;

export type Size = keyof typeof SIZES;

/** The beginning of the name of every folder that belongs to a browser. */
export const PROFILE = "browser-";

export type BrowserProblem =
  "cancelled" | "missing" | "start" | "no_page" | "late" | "gone" | "large";

export class BrowserError extends Error {
  readonly problem: BrowserProblem;
  constructor(problem: BrowserProblem, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "BrowserError";
    this.problem = problem;
  }
}

export interface OpenOptions extends Omit<DoorOptions, "refused"> {
  /**
   * The folder of the run. What Chromium needs on the disk is made inside it and removed when the browser ends. It has one browser at a
   * time: whoever opens one there ends what a killed program has left.
   */
  readonly folder: string;
  /** Ends the browser, whatever it does. */
  readonly signal: AbortSignal;
}

export interface Navigation {
  readonly ok: boolean;
  /** Where it ended, which is another place after a redirect. */
  readonly url: string;
  readonly status: number | null;
  readonly title: string;
  readonly reason?: string;
}

export interface Link {
  readonly text: string;
  readonly url: string;
}

export interface PageText {
  readonly url: string;
  readonly title: string;
  readonly text: string;
  readonly links: readonly Link[];
  /** The page has more than this. */
  readonly isCut: boolean;
}

export interface Shot {
  readonly url: string;
  readonly size: Size;
  readonly width: number;
  readonly height: number;
  /** A PNG, or a JPEG when the page has too many colours for one. */
  readonly image: Buffer;
}

const START_MS = 30_000;
const OPEN_MS = 30_000;
/** A page that has its text is of use, although one of its pictures never comes. */
const REST_MS = 5_000;
const STEP_MS = 15_000;
/** Whoever has not ended by itself after this is killed. */
const CLOSE_MS = 5_000;
/** From the best to the smallest. */
const FORMS = [{ type: "png" }, ...[80, 50, 20].map((quality) => ({ type: "jpeg", quality }))] as {
  readonly type: "png" | "jpeg";
  readonly quality?: number;
}[];
/** So often a page that leaves in the middle is read again, with this pause between. */
const MOST_READS = 40;
const READ_AGAIN_MS = 25;
const MOST_LETTERS = 200_000;
const MOST_LINKS = 200;
const MOST_REFUSALS = 200;

/** Every way of Chromium around a proxy, closed. The last one is Chromium's own word for a profile that lives in memory only. */
const CLOSED_WAYS: readonly string[] = [
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--disable-quic",
  "--dns-prefetch-disable",
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  "--incognito",
];

/**
 * What Chromium gets of the surroundings: nothing of ours. The keys of the person can stand there, and a page that breaks out of its
 * renderer would read them.
 */
export const surroundingsIn = (folder: string): Record<string, string> => ({
  ...{ HOME: folder, TMPDIR: folder, XDG_CONFIG_HOME: folder, XDG_CACHE_HOME: folder },
  ...{ PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
});

/** What did not happen: everything of the run once, and what the page of now has tried. */
class Heard {
  readonly all: Refusal[] = [];
  now: Refusal[] = [];
  readonly refused = (one: Refusal): void => {
    const isIn = (list: readonly Refusal[]) =>
      list.length >= MOST_REFUSALS ||
      list.some((known) => known.target === one.target && known.reason === one.reason);
    if (!isIn(this.all)) this.all.push(one);
    if (!isIn(this.now)) this.now.push(one);
  };
}

/** The page that is open, and who reads it. */
interface Tab {
  readonly page: Page;
  readonly cdp: CDPSession;
}

interface Started {
  readonly context: BrowserContext;
  readonly first: Tab;
  readonly door: Door;
  readonly profile: string;
  readonly heard: Heard;
  readonly options: OpenOptions;
}

export class BrowserRun {
  readonly #started: Started;
  readonly #ended = new AbortController();
  #tab: Tab;
  /** Nothing was opened in it yet. */
  #isFresh = true;
  /** The page that we are making now. Every other new one is a window of the page before. */
  #making: Promise<Page | null> = Promise.resolve(null);
  /** Where the page itself was going last, which a redirect changes. */
  #going = "";
  #hasPage = false;
  #closed: Promise<void> | null = null;

  private constructor(started: Started) {
    this.#started = started;
    const { context, first, options } = started;
    this.#tab = first;
    // Killed, crashed or closed: nothing that waits for the browser waits any longer.
    context.once("close", () => this.#ended.abort());
    context.on("page", (other) => void this.#closeWindow(other));
    this.#watch(first.page);
    options.signal.addEventListener("abort", this.#stop, { once: true });
  }

  readonly #stop = () => void this.close();

  /** Starts Chromium. A cancel before the end of the start leaves nothing behind, and a cancel before the start starts nothing. */
  static async open(options: OpenOptions): Promise<BrowserRun> {
    const { signal, folder } = options;
    if (signal.aborted) throw cancelled();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await clearLeftovers(folder);
    const profile = await mkdtemp(join(folder, PROFILE));
    const heard = new Heard();
    const door = await Door.open({ ...options, refused: heard.refused });
    try {
      const context = await start(profile, door);
      if (signal.aborted) throw cancelled();
      const first = await tabOf(context, context.pages()[0] ?? (await context.newPage()));
      if (signal.aborted) throw cancelled();
      return new BrowserRun({ context, first, door, profile, heard, options });
    } catch (error) {
      await door.close();
      await endPrograms(profile);
      await rm(profile, { recursive: true, force: true, maxRetries: 5 });
      throw signal.aborted ? cancelled() : error;
    }
  }

  get door(): Door {
    return this.#started.door;
  }

  get profile(): string {
    return this.#started.profile;
  }

  /** Everything that was refused so far, each thing once. */
  get refusals(): readonly Refusal[] {
    return this.#started.heard.all;
  }

  /** What was refused since the last address was opened. */
  get refusedNow(): readonly Refusal[] {
    return this.#started.heard.now;
  }

  /** Whether it can still be used. */
  get isOpen(): boolean {
    return !this.#ended.signal.aborted && this.#closed === null;
  }

  /** The address of the page that is open, or null. */
  get url(): string | null {
    return this.#hasPage ? this.#tab.page.url() : null;
  }

  /** Opens an address, or says why it does not. After a failure no page is open, so nobody takes the one before for it. */
  async navigate(url: string): Promise<Navigation> {
    const { heard, options, door } = this.#started;
    this.#hasPage = false;
    const failed = (reason: string, status: number | null = null): Navigation => ({
      ...{ ok: false, url: this.#going, status, title: "", reason },
    });
    this.#going = url;
    const first = decide(url, options.allowed);
    if (!first.allowed) return failed(first.reason);
    if (!this.#isFresh) await this.#nextTab();
    this.#isFresh = false;
    // From here on it is the new page that goes and that is refused something.
    this.#going = url;
    heard.now = [];
    const { page } = this.#tab;
    let response: Response | null;
    try {
      const going = page.goto(url, { waitUntil: "domcontentloaded", timeout: OPEN_MS });
      response = await this.#during(going, OPEN_MS + STEP_MS);
    } catch (error) {
      if (error instanceof BrowserError) throw error;
      if (isLate(error)) return failed(`the page did not come within ${OPEN_MS / 1_000} seconds`);
      return failed(this.#refusedAt(this.#going) ?? firstLine(error));
    }
    const status = response?.status() ?? null;
    // Without a tunnel the door answers instead of the site, and it says so.
    const mark = response === null ? null : await this.#during(response.headerValue(MARK));
    if (mark === door.mark)
      return failed(this.#refusedAt(this.#going) ?? "nobody answers there", status);
    await this.#during(page.waitForLoadState("load", { timeout: REST_MS }), STEP_MS).catch(
      (error: unknown) => {
        if (!isLate(error)) throw error;
      },
    );
    const read = await this.#read().catch((error: unknown) => {
      if (error instanceof BrowserError && error.problem === "no_page") return error.message;
      throw error;
    });
    if (typeof read === "string") return failed(read, status);
    const { title, url: at } = read;
    this.#hasPage = true;
    const isGood = status === null || status < 400;
    return {
      ...{ ok: isGood, url: at, status, title },
      ...(isGood ? {} : { reason: `the site answered with ${status}` }),
    };
  }

  /**
   * A page can hold on to its place: with dialogs that never end, with a program that never ends, or by coming again as soon as it is there.
   * So every address has a page of its own, and the one before it goes, whatever it does.
   */
  async #nextTab(): Promise<void> {
    const { context } = this.#started;
    const { page: before } = this.#tab;
    const making = context.newPage();
    this.#making = making.catch(() => null); // intentionally ignored: the line below reports it
    this.#tab = await this.#during(making.then((page) => tabOf(context, page)));
    this.#watch(this.#tab.page);
    void before.close().catch(() => undefined); // intentionally ignored: the browser goes, and it goes with it
  }

  /** What the page of now does beside its text. */
  #watch(page: Page): void {
    const { refused } = this.#started.heard;
    page.once("crash", () => {
      if (this.#tab.page === page) this.#ended.abort();
    });
    page.on("request", (request) => {
      const isWhole = request.isNavigationRequest() && request.frame() === page.mainFrame();
      if (isWhole && this.#tab.page === page) this.#going = request.url();
    });
    page.on("dialog", (dialog) => {
      const reason = `a dialog (${dialog.type()}) is dismissed`;
      refused({ where: "dialog", target: shortly(page.url()), reason });
      void dialog.dismiss().catch(() => undefined); // intentionally ignored: the page went away with its dialog
    });
    page.on("download", (download) => {
      const reason = "a download is refused: no file leaves the browser";
      refused({ where: "download", target: shortly(download.url()), reason });
      void download.cancel().catch(() => undefined); // intentionally ignored: Chromium has refused it by itself
    });
  }

  async #closeWindow(other: Page): Promise<void> {
    if (other === (await this.#making)) return;
    const reason = "a second window is closed";
    this.#started.heard.refused({ where: "window", target: shortly(other.url()), reason });
    await other.close().catch(() => undefined); // intentionally ignored: it has closed itself
  }

  #refusedAt(url: string): string | undefined {
    const target = URL.canParse(url) ? placeOf(new URL(url))?.target : undefined;
    const why = this.refusedNow.findLast((one) => one.target === target);
    return why === undefined ? undefined : `${why.target}: ${why.reason}`;
  }

  /** The text that a person would see on the page, and where its links go. What stands in a frame is not in it. */
  async text(): Promise<PageText> {
    this.#mustHavePage();
    return this.#read();
  }

  /** The page as a picture of at most so many bytes, at one of the sizes: what a person sees first, and no more. */
  async screenshot(size: Size, mostBytes: number): Promise<Shot> {
    this.#mustHavePage();
    const { page } = this.#tab;
    const here = originOf(page.url());
    const isElsewhere = (at: string) => originOf(at) !== here;
    // A page can lead to another host in the middle of this. Its picture would have the name of the wrong one, or never come, and then none
    // of this page comes any more. So nobody has it open after that.
    const left = Promise.withResolvers<never>();
    left.promise.catch(() => undefined); // intentionally ignored: whoever waits for a picture hears it
    const moved = () => {
      this.#hasPage = false;
      const text = "the page went to another place meanwhile, so open that one";
      return new BrowserError("no_page", text);
    };
    const onMove = () => {
      if (isElsewhere(page.url())) left.reject(moved());
    };
    page.on("framenavigated", onMove);
    try {
      await this.#during(page.setViewportSize(SIZES[size]));
      for (const form of FORMS) {
        const drawing = page.screenshot({ ...form, timeout: STEP_MS });
        const image = await this.#during(Promise.race([drawing, left.promise]));
        if (image.length > mostBytes) continue;
        // What we hear of the page can be behind what was drawn, so the page itself says where it is now.
        const { url } = await this.#read();
        if (isElsewhere(url)) throw moved();
        return { url, size, ...SIZES[size], image };
      }
    } finally {
      page.off("framenavigated", onMove);
    }
    throw new BrowserError("large", `the picture is larger than ${mostBytes >> 10} KB`);
  }

  /** Ends the browser and everything that belongs to it. Calling it again waits for the same end. */
  close(): Promise<void> {
    this.#closed ??= this.#close();
    return this.#closed;
  }

  async #close(): Promise<void> {
    const { context, door, profile, options } = this.#started;
    options.signal.removeEventListener("abort", this.#stop);
    this.#ended.abort();
    this.#hasPage = false;
    // First the way out. Whatever still runs in there reaches nobody any more.
    await door.close();
    const closing = context.close().catch(() => undefined); // intentionally ignored: Chromium is gone already, by a crash or a kill
    await Promise.race([closing, pause(CLOSE_MS, undefined, { ref: false })]);
    await endPrograms(profile);
    await rm(profile, { recursive: true, force: true, maxRetries: 5 });
  }

  #mustHavePage(): void {
    if (this.#started.options.signal.aborted) throw cancelled();
    if (!this.isOpen) throw gone();
    if (!this.#hasPage) throw new BrowserError("no_page", "no page is open");
  }

  /**
   * Read in a world of our own beside that of the page (`Page.createIsolatedWorld`): the page can change neither what our words mean there
   * nor how long the answer is.
   */
  async #read(): Promise<PageText> {
    const { cdp } = this.#tab;
    const reading = async () => {
      const { frameTree } = await cdp.send("Page.getFrameTree");
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
        ...{ frameId: frameTree.frame.id, worldName: "reader" },
      });
      return cdp.send("Runtime.evaluate", {
        ...{ contextId: executionContextId, expression: READER, returnByValue: true },
        timeout: STEP_MS,
      });
    };
    // A page can go on to its next place in the middle of this, and the world in which we read goes with the one before.
    const readable = async () => {
      for (let again = MOST_READS; again > 0; again -= 1) {
        const found = await reading().catch((error: unknown) => {
          if (!/Protocol error/.test(firstLine(error)) || this.#ended.signal.aborted) throw error;
          return null;
        });
        if (found !== null) return found;
        await pause(READ_AGAIN_MS);
      }
      throw new BrowserError("no_page", "the page never stays, so nobody can read it");
    };
    const { result, exceptionDetails } = await this.#during(readable());
    if (exceptionDetails !== undefined)
      throw new Error(`the page cannot be read: ${exceptionDetails.text}`);
    return result.value as PageText;
  }

  /** One step, which a cancel and the end of the browser cut short. A browser that does not answer in time is ended. */
  async #during<T>(work: Promise<T>, ms = STEP_MS): Promise<T> {
    const { signal } = this.#started.options;
    const over = Promise.withResolvers<never>();
    const onEnd = () => over.reject(signal.aborted ? cancelled() : gone());
    const { signal: ended } = this.#ended;
    if (ended.aborted) onEnd();
    else ended.addEventListener("abort", onEnd, { once: true });
    const timer = setTimeout(() => {
      const text = `the page has not answered within ${ms / 1_000} seconds, so the browser was ended`;
      over.reject(new BrowserError("late", text));
      void this.close();
    }, ms);
    try {
      return await Promise.race([work, over.promise]);
    } catch (error) {
      // What it was doing fails in many words when the browser goes. Why it goes is the answer.
      if (signal.aborted) throw cancelled();
      if (ended.aborted && !(error instanceof BrowserError)) throw gone();
      throw error;
    } finally {
      clearTimeout(timer);
      ended.removeEventListener("abort", onEnd);
    }
  }
}

const cancelled = () => new BrowserError("cancelled", "the browser was stopped");
const gone = () => new BrowserError("gone", "the browser has ended");
const firstLine = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0] ?? "";

/** Runs in the page. A page can give its own parts the names of ours (`<img name="body">`), so nothing is asked by its name. */
const READER = `(() => {
  const all = (what) => Document.prototype.querySelectorAll.call(document, what);
  const text = all("body")[0]?.innerText ?? "";
  const links = [];
  for (const link of all("a[href]")) {
    if (links.length >= ${MOST_LINKS}) break;
    const words = (link.innerText ?? "").replace(/\\s+/g, " ").trim().slice(0, 200);
    // Only the beginning of an address would lead to another page.
    if (words !== "" && /^https?:$/.test(link.protocol) && link.href.length <= 2000) links.push({ text: words, url: link.href });
  }
  const title = (all("title")[0]?.textContent ?? "").replace(/\\s+/g, " ").trim().slice(0, 300);
  return { url: location.href, title, text: text.slice(0, ${MOST_LETTERS}), links, isCut: text.length > ${MOST_LETTERS} };
})()`;

/** How Chromium is started: without a window, in its own sandbox, with the door as its only way, and with nothing of our surroundings. */
export const startOf = (profile: string, { port, username, password }: Door) => ({
  headless: true,
  // Without this word Playwright starts it without its sandbox.
  chromiumSandbox: true,
  acceptDownloads: false,
  // Without this word Playwright makes a folder of its own beside the one of the run, and leaves it there when we are killed or when there
  // is no Chromium.
  artifactsDir: profile,
  viewport: SIZES.desktop,
  // A page learns nothing about the person from these two.
  ...{ locale: "en-US", timezoneId: "UTC" },
  // Playwright writes this exception from the exceptions by itself, but for a word in the surroundings of the person that leaves it out.
  proxy: { server: `http://127.0.0.1:${port}`, username, password, bypass: "<-loopback>" },
  args: [...CLOSED_WAYS],
  env: surroundingsIn(profile),
  timeout: START_MS,
  // Its own answer to Ctrl-C would end our whole program.
  ...{ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false },
});

async function start(profile: string, door: Door): Promise<BrowserContext> {
  // It takes longer to load than most commands of the program do, and most runs open no page.
  const { chromium } = await import("playwright-core");
  try {
    return await chromium.launchPersistentContext(profile, startOf(profile, door));
  } catch (error) {
    if (
      /Executable doesn't exist/i.test(firstLine(error)) ||
      /playwright install/i.test(String(error))
    )
      throw new BrowserError("missing", MISSING, { cause: error });
    throw new BrowserError("start", `Chromium did not start: ${firstLine(error)}`, {
      cause: error,
    });
  }
}

/** Playwright names the error, and its class is only there once it is loaded. */
const isLate = (error: unknown): boolean => (error as Error).name === "TimeoutError";

/** What to do when there is no Chromium. Nothing is ever downloaded for a run. */
export const MISSING =
  "there is no Chromium for the browser on this computer, and nothing was downloaded. Install it once with: npx playwright-core@1.66.1 install chromium-headless-shell";

const tabOf = async (context: BrowserContext, page: Page): Promise<Tab> => ({
  page,
  cdp: await context.newCDPSession(page),
});
const shortly = (url: string): string => url.slice(0, 200);
const originOf = (url: string): string => (URL.canParse(url) ? new URL(url).origin : url);

/**
 * Takes away what a browser has left behind whose program was killed. Chromium ends by itself when nobody holds the other end of its pipe;
 * one that did not is ended here.
 */
export async function clearLeftovers(folder: string): Promise<void> {
  const names = await readdir(folder).catch(() => []); // intentionally ignored: then nothing is left
  for (const name of names.filter((one) => one.startsWith(PROFILE))) {
    await endPrograms(join(folder, name));
    await rm(join(folder, name), { recursive: true, force: true, maxRetries: 5 });
  }
}
