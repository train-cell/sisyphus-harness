/**
 * The browser of a run (plan H9): it starts with the first page and ends with the run. What it may reach is what the person has said yes to
 * in this run, and never an address that `config/browser.json` in the app folder has not opened. A project cannot write that file, because
 * whoever has written the project would choose what a page may reach on this computer.
 */
import { readFile, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  type Allowed,
  BrowserError,
  type BrowserProblem,
  BrowserRun,
  type CompanyProxy,
  decide,
  NOTHING_ALLOWED,
  placeOf,
} from "@harness/browser";
import { type KernelClient, parseStrict } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import {
  type BrowserDesk,
  type KeptPicture,
  type OpenedPage,
  OWN_TOOL_FLAGS,
  type PictureSize,
  preparePicture,
  type ReadPage,
  shownOf,
  ToolError,
} from "@harness/tools";
import { UsageError } from "../errors.ts";
import { readCompany } from "./company.ts";
import { RunHosts } from "./hosts.ts";
import { SCRATCH } from "./scratch.ts";

const FILE = "config/browser.json";
const MOST_BYTES = 4_096;
/** What the store takes as one content. */
const MOST_PICTURE = 1 << 20;
/** The programs of a page work as long as it is open, and a question can wait for hours. A page without a step for so long is closed. */
const IDLE_MS = 10 * 60_000;

const CODES: Readonly<Record<BrowserProblem, string>> = {
  cancelled: "ERR_TOOL_STOPPED",
  missing: "ERR_BROWSER_MISSING",
  start: "ERR_BROWSER_START",
  no_page: "ERR_BROWSER_NO_PAGE",
  late: "ERR_BROWSER_LATE",
  gone: "ERR_BROWSER_GONE",
  large: "ERR_BROWSER_PICTURE",
};

/** `{"loopback": true, "private_networks": true}`: whether a page may come from this computer or from the network at home. Both are off. */
export async function readBrowserFile(appHome: string): Promise<Allowed> {
  let text: string;
  try {
    text = await readFile(join(appHome, FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NOTHING_ALLOWED;
    throw error;
  }
  const found = parseStrict(text, MOST_BYTES) as Readonly<Record<string, unknown>> | null;
  const { loopback = false, private_networks = false, ...others } = found ?? {};
  const [strange] = Object.keys(others);
  if (strange !== undefined) throw new UsageError(`${FILE} has "${strange}", which nobody knows`);
  if (typeof loopback !== "boolean" || typeof private_networks !== "boolean")
    throw new UsageError(
      `${FILE} cannot be read: "loopback" and "private_networks" are true or false`,
    );
  return { loopback, privateNetworks: private_networks };
}

interface AroundBrowser extends Pick<RunBrowserOptions, "system"> {
  readonly sees: boolean;
  readonly appHome: string;
  readonly contract: TaskContract;
  /** Whether somebody sits here. Only they can say yes to a host. */
  readonly hasPerson: boolean;
  readonly hosts: RunHosts;
  readonly note: (text: string) => void;
}

/** The tools that ask a person about each host, and that are switched on. A run at home has none of them, and it says so. */
export const outsideTools = (isOn: (flag: string) => boolean): readonly string[] => [
  ...(isOn(OWN_TOOL_FLAGS.browser.flag_id) ? ["the browser"] : []),
  ...(isOn(OWN_TOOL_FLAGS.web.flag_id) ? ["the tool web"] : []),
];

/** The browser of a run, or null when the run has none. It has not started yet. */
export async function browserOf(
  { appHome, contract, system, sees, hasPerson, hosts, note }: AroundBrowser,
  isOn: (flag: string) => boolean,
): Promise<RunBrowser | null> {
  if (!contract.tool_classes.includes("browser") || !isOn(OWN_TOOL_FLAGS.browser.flag_id))
    return null;
  if (!hasPerson) {
    note("the browser is not there, because nobody is here to allow a host");
    return null;
  }
  const folder = join(appHome, SCRATCH, contract.run_id);
  const { project_id: projectId } = contract.project;
  const allowed = await readBrowserFile(appHome);
  const { proxy } = await readCompany(appHome);
  return new RunBrowser({
    ...{ folder, system, sees, projectId, allowed, hosts },
    ...(proxy === undefined ? {} : { proxy }),
  });
}

export interface RunBrowserOptions {
  /** The folder of the run for what goes away with it. */
  readonly folder: string;
  readonly allowed: Allowed;
  readonly system: Pick<KernelClient, "call">;
  readonly projectId: string;
  /** Whether the model gets the pictures that it takes. */
  readonly sees?: boolean;
  readonly hosts?: RunHosts;
  /** The proxy of a company. Which certificates count for Chromium says the system. */
  readonly proxy?: CompanyProxy;
  readonly idleMs?: number;
}

export class RunBrowser implements BrowserDesk {
  readonly #options: RunBrowserOptions;
  #open: { readonly run: BrowserRun; readonly end: AbortController } | null = null;
  /** One step after the other: there is one page. */
  #last: Promise<unknown> = Promise.resolve();
  #idle: NodeJS.Timeout | undefined;

  readonly isAllowed: BrowserDesk["isAllowed"];
  readonly allow: BrowserDesk["allow"];

  constructor(options: RunBrowserOptions) {
    this.#options = options;
    ({ isAllowed: this.isAllowed, allow: this.allow } = options.hosts ?? new RunHosts());
  }

  get at(): string | null {
    const url = this.#open?.run.url ?? null;
    return url === null || !/^https?:/.test(url) ? null : (placeOf(new URL(url))?.target ?? null);
  }

  targetOf(place: string): string {
    return targetIn(place, this.#options.allowed, "ERR_BROWSER_ADDRESS");
  }

  addressOf(place: string): string {
    return new URL(addressOf(place)).href;
  }

  open(url: string, signal: AbortSignal): Promise<OpenedPage> {
    return this.#step(signal, async () => {
      const run = await this.#running(signal);
      const { ok, url: at, title, reason } = await run.navigate(addressOf(url));
      const refused = run.refusedNow.map(({ target, reason: why }) => ({ target, reason: why }));
      return { ok, url: at, title, refused, ...(reason === undefined ? {} : { reason }) };
    });
  }

  read(signal: AbortSignal): Promise<ReadPage> {
    return this.#step(signal, async () => (await this.#running(signal)).text());
  }

  picture(size: PictureSize, signal: AbortSignal): Promise<KeptPicture> {
    return this.#step(signal, async () => {
      const run = await this.#running(signal);
      const { url, width, height, image } = await run.screenshot(size, MOST_PICTURE);
      const { system, projectId: project_id, sees = false } = this.#options;
      const { sha256, bytes } = await system.call("store.put_blob", {
        ...{ project_id, retention_class: "session", data_hex: image.toString("hex") },
      });
      const kept = { url, width, height, bytes, handle: `evidence://${sha256}` };
      return sees ? { ...kept, shown: shownOf(await preparePicture(image, signal)) } : kept;
    });
  }

  async close(): Promise<void> {
    this.#open?.end.abort();
    await this.#last;
    clearTimeout(this.#idle);
    await this.#open?.run.close();
    // intentionally ignored: the folder stays when something else of the run still has copies in it
    await rmdir(this.#options.folder).catch(() => undefined);
  }

  /** The browser that is there, or a new one when there is none or the last one has ended. */
  async #running(signal: AbortSignal): Promise<BrowserRun> {
    if (this.#open?.run.isOpen === true) return this.#open.run;
    await this.#open?.run.close();
    this.#open = null;
    const { folder, allowed, proxy } = this.#options;
    const end = new AbortController();
    const stop = () => end.abort();
    signal.addEventListener("abort", stop, { once: true });
    try {
      if (signal.aborted) end.abort();
      const run = await BrowserRun.open({
        ...{ folder, allowed, mayReach: this.isAllowed, signal: end.signal },
        ...(proxy === undefined ? {} : { proxy }),
      });
      this.#open = { run, end };
      return run;
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  /** Whoever stops the call ends the browser: nothing else ends a page that does something by itself. */
  #step<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(async () => {
      clearTimeout(this.#idle);
      const stop = () => this.#open?.end.abort();
      signal.addEventListener("abort", stop, { once: true });
      try {
        if (signal.aborted) throw new BrowserError("cancelled", "it was stopped before it began");
        return await work();
      } catch (error) {
        if (!(error instanceof BrowserError)) throw error;
        throw new ToolError(CODES[error.problem], error.message, "none");
      } finally {
        signal.removeEventListener("abort", stop);
        this.#idle = setTimeout(stop, this.#options.idleMs ?? IDLE_MS).unref();
      }
    });
    this.#last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }
}

/** A host by itself is one of https, as in the address line of every browser. */
export const addressOf = (place: string): string =>
  /^[a-z][a-z0-9+.-]*:\/\//i.test(place) ? place : `https://${place}`;

/** `host:port` of an address or of a host, as the kernel is asked. It throws when no page may go there, whoever says yes. */
export function targetIn(place: string, allowed: Allowed, code: string): string {
  const url = addressOf(place);
  const answer = decide(url, allowed);
  const target = URL.canParse(url) ? placeOf(new URL(url))?.target : undefined;
  if (answer.allowed && target !== undefined) return target;
  const reason = answer.allowed ? "it names no host" : answer.reason;
  throw new ToolError(code, `no page goes there: ${reason}`, "none");
}
