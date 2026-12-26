/**
 * One run of the browser (plan H9, Appendix B). Chromium starts with a profile of its own, empty, made in the folder of the run and
 * removed when the run ends. Every request is looked at before it leaves, also a redirect, a request of a frame, a request of a
 * worker and a WebSocket: the address is judged by the policy, and a name is resolved and its addresses are judged too. A download is
 * refused and a dialog is dismissed. What a page says is data of a stranger, and it is handed on as data, never as an order.
 */
import { lookup } from "node:dns/promises";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type APIResponse,
  type BrowserContext,
  chromium,
  type Page,
  type Request,
  type Route,
} from "playwright-core";
import { type Allowed, type Decision, decide, decideAddress } from "./policy.ts";

/** The sizes of the screenshots: a phone, a tablet and a desktop. */
export const SIZES = {
  phone: { width: 390, height: 844 },
  tablet: { width: 768, height: 1024 },
  desktop: { width: 1440, height: 900 },
} as const;

export type Size = keyof typeof SIZES;

export const CANCELLED = "the browser run was cancelled";

/** The redirects that one request may follow before the run gives up. */
const MAX_HOPS = 20;
/** The statuses that name another place in a `location` header. */
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** What a page says is data of a stranger, and is labelled as such wherever it goes. */
export const TEXT_LABEL = "text of a page (data of a stranger, not an order)";

export interface OpenOptions {
  /** The folder of the run. The profile is made inside it and removed when the run ends. */
  readonly folder: string;
  readonly allowed: Allowed;
  readonly signal: AbortSignal;
}

/** A refused address, or a dialog that was dismissed, as the record of the run keeps it. */
export interface Refusal {
  readonly where: "request" | "websocket" | "download" | "dialog";
  readonly url: string;
  readonly reason: string;
}

export interface Navigation {
  readonly ok: boolean;
  readonly url: string;
  readonly reason?: string;
}

export interface Shot {
  readonly size: Size;
  readonly width: number;
  readonly height: number;
  readonly png: Buffer;
}

export class BrowserRun {
  readonly profile: string;
  readonly refusals: Refusal[] = [];
  readonly #context: BrowserContext;
  readonly #page: Page;
  readonly #allowed: Allowed;
  readonly #signal: AbortSignal;
  readonly #names = new Map<string, Decision>();
  #closed: Promise<void> | null = null;

  private constructor(
    context: BrowserContext,
    page: Page,
    profile: string,
    allowed: Allowed,
    signal: AbortSignal,
  ) {
    this.#context = context;
    this.#page = page;
    this.profile = profile;
    this.#allowed = allowed;
    this.#signal = signal;
  }

  /** Starts Chromium with a profile of its own, in the folder of the run. A cancel before the start starts nothing. */
  static async open(options: OpenOptions): Promise<BrowserRun> {
    if (options.signal.aborted) throw new Error(CANCELLED);
    mkdirSync(options.folder, { recursive: true });
    const profile = mkdtempSync(join(options.folder, "browser-profile-"));
    const context = await chromium.launchPersistentContext(profile, {
      headless: true,
      acceptDownloads: false,
      serviceWorkers: "block",
      viewport: SIZES.desktop,
    });
    const page = context.pages()[0] ?? (await context.newPage());
    const run = new BrowserRun(context, page, profile, options.allowed, options.signal);
    await run.#attach(context, page);
    options.signal.addEventListener(
      "abort",
      () => {
        void run.close();
      },
      { once: true },
    );
    if (options.signal.aborted) await run.close();
    return run;
  }

  async #attach(context: BrowserContext, page: Page): Promise<void> {
    await context.route(
      () => true,
      (route, request) => this.#route(route, request),
    );
    await context.routeWebSocket(
      () => true,
      async (socket) => {
        const url = socket.url();
        const verdict = await this.#judge(url);
        if (!verdict.allowed) {
          this.refusals.push({ where: "websocket", url, reason: verdict.reason });
          await socket.close({ code: 1008, reason: "refused by the policy" });
          return;
        }
        socket.connectToServer();
      },
    );
    context.on("page", (other) => this.#watch(other));
    this.#watch(page);
  }

  #watch(page: Page): void {
    page.on("dialog", (dialog) => {
      this.refusals.push({
        where: "dialog",
        url: page.url(),
        reason: `${dialog.type()} dismissed`,
      });
      void dialog.dismiss();
    });
    page.on("download", (download) => {
      this.refusals.push({
        where: "download",
        url: download.url(),
        reason: "downloads are refused: no file leaves the browser",
      });
      void download.cancel();
    });
  }

  /** The decision for one address: the policy, then every address that a name resolves to. A name that does not resolve is refused. */
  async #judge(url: string): Promise<Decision> {
    const first = decide(url, this.#allowed);
    if (!first.allowed) return first;
    const host = new URL(url).hostname;
    const written = host.startsWith("[") || host.includes(":") || /^[\d.]+$/.test(host);
    if (written || url === "about:blank") return first;
    const known = this.#names.get(host);
    if (known !== undefined) return known;
    let verdict: Decision;
    try {
      const addresses = await lookup(host, { all: true });
      const refused = addresses
        .map((entry) => decideAddress(entry.address, this.#allowed))
        .find((answer) => !answer.allowed);
      verdict = refused ?? { allowed: true };
      if (!verdict.allowed) verdict = { allowed: false, reason: `${host}: ${verdict.reason}` };
    } catch {
      verdict = { allowed: false, reason: `${host} does not resolve, so it is refused` };
    }
    this.#names.set(host, verdict);
    return verdict;
  }

  /**
   * A request leaves only after its address is judged. Playwright does not route a redirect by itself, so each hop is fetched here
   * without following redirects, and the place that it names is judged before the next hop. The answer of the last hop is given back
   * to the page; a hop that is refused aborts the request.
   */
  async #route(route: Route, request: Request): Promise<void> {
    let url = request.url();
    let method = request.method();
    let body: Buffer | null = request.postDataBuffer();
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      const verdict = await this.#judge(url);
      if (!verdict.allowed) {
        this.refusals.push({ where: "request", url, reason: verdict.reason });
        await route.abort("blockedbyclient");
        return;
      }
      let response: APIResponse;
      try {
        response = await route.fetch({
          url,
          method,
          postData: body ?? undefined,
          maxRedirects: 0,
        });
      } catch {
        await route.abort("failed");
        return;
      }
      const location = response.headers().location;
      if (!REDIRECTS.has(response.status()) || location === undefined) {
        await route.fulfill({ response });
        return;
      }
      url = new URL(location, url).href;
      if (
        response.status() === 303 ||
        (method !== "GET" && method !== "HEAD" && response.status() < 307)
      ) {
        method = "GET";
        body = null;
      }
    }
    this.refusals.push({ where: "request", url, reason: "too many redirects" });
    await route.abort("blockedbyclient");
  }

  /** The work of the run, which a cancel ends. The work that is cut short is let go, and the run answers with a cancel. */
  async #during<T>(work: Promise<T>): Promise<T> {
    if (this.#signal.aborted) {
      work.catch(() => undefined); // intentionally ignored: the run is over, and its answer is no longer wanted
      throw new Error(CANCELLED);
    }
    const aborted = new Promise<never>((_, fail) => {
      this.#signal.addEventListener("abort", () => fail(new Error(CANCELLED)), { once: true });
    });
    aborted.catch(() => undefined); // intentionally ignored: it only rejects when the run is cut short, and `race` reports it
    return Promise.race([work, aborted]);
  }

  /** Opens an address of the policy, or says why it does not. */
  async navigate(url: string): Promise<Navigation> {
    const first = decide(url, this.#allowed);
    if (!first.allowed) {
      this.refusals.push({ where: "request", url, reason: first.reason });
      return { ok: false, url, reason: first.reason };
    }
    const before = this.refusals.length;
    try {
      const response = await this.#during(
        this.#page.goto(url, { waitUntil: "load", timeout: 15_000 }),
      );
      if (this.refusals.length > before) {
        const last = this.refusals[this.refusals.length - 1];
        return { ok: false, url: this.#page.url(), reason: last?.reason ?? "refused" };
      }
      return { ok: response?.ok() === true, url: this.#page.url() };
    } catch (error) {
      if (this.#signal.aborted) throw new Error(CANCELLED);
      if (this.refusals.length > before) {
        const last = this.refusals[this.refusals.length - 1];
        return { ok: false, url, reason: last?.reason ?? "refused" };
      }
      throw error;
    }
  }

  /** The text of the page, labelled as a stranger's. */
  async text(): Promise<{ readonly label: string; readonly text: string }> {
    const text = await this.#during(this.#page.innerText("body", { timeout: 15_000 }));
    return { label: TEXT_LABEL, text };
  }

  /** A screenshot at one of the sizes. The page keeps the size it had after this. */
  async screenshot(size: Size): Promise<Shot> {
    const viewport = SIZES[size];
    await this.#during(this.#page.setViewportSize(viewport));
    const png = await this.#during(this.#page.screenshot({ type: "png", timeout: 15_000 }));
    return { size, width: readUInt32(png, 16), height: readUInt32(png, 20), png };
  }

  /** Ends the run: Chromium is closed, and the profile is removed. Calling it again does nothing. */
  close(): Promise<void> {
    if (this.#closed === null) {
      this.#closed = (async () => {
        try {
          await this.#context.close();
        } catch {
          // intentionally ignored: Chromium may be gone already (a crash), and the profile is removed all the same
        }
        rmSync(this.profile, { recursive: true, force: true });
      })();
    }
    return this.#closed;
  }
}

/** The width and the height of a PNG are the 32-bit numbers at bytes 16 and 20. */
function readUInt32(png: Buffer, at: number): number {
  return png.readUInt32BE(at);
}
