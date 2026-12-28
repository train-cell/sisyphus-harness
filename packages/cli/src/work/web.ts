/**
 * The tool `web` of a run (plan §7.2): pages as text through the door of the browser, and the search service that the person has written into
 * `config/search.json` of the app folder. There is none without that file, and none is proposed. A project cannot write it, because whoever
 * has written the project would choose who hears the words of a search.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  type Allowed,
  decide,
  PageReader,
  placeOf,
  ReaderError,
  type ReaderProblem,
  wordsOf,
} from "@harness/browser";
import { parseStrict } from "@harness/protocol";
import { BRAND } from "@harness/protocol/brand";
import type { TaskContract } from "@harness/runtime";
import {
  type FoundPage,
  OWN_TOOL_FLAGS,
  type ReadPage,
  ToolError,
  type WebDesk,
} from "@harness/tools";
import { UsageError } from "../errors.ts";
import { addressOf, readBrowserFile, targetIn } from "./browser.ts";
import { type Company, readCompany } from "./company.ts";
import type { RunHosts } from "./hosts.ts";

const FILE = "config/search.json";
const MOST_FILE_BYTES = 4_096;
/** So many pages are kept for the call that reads on. Each is at most a few megabytes. */
const KEPT = 4;
/** The service stands where the person has put it, and that can be this computer or the one beside it. */
const WHERE_THE_PERSON_SAYS: Allowed = { loopback: true, privateNetworks: true };

const CODES: Readonly<Record<ReaderProblem, string>> = {
  cancelled: "ERR_TOOL_STOPPED",
  refused: "ERR_WEB_ADDRESS",
  gone: "ERR_WEB_GONE",
  late: "ERR_WEB_LATE",
  status: "ERR_WEB_STATUS",
  kind: "ERR_WEB_KIND",
};

/** `{"searxng": "http://127.0.0.1:8888"}`: the address of a SearXNG of the person, or of one that they trust. Null without the file. */
export async function readSearchFile(appHome: string): Promise<URL | null> {
  let text: string;
  try {
    text = await readFile(join(appHome, FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const found = parseStrict(text, MOST_FILE_BYTES) as Readonly<Record<string, unknown>> | null;
  const { searxng, ...others } = found ?? {};
  const [strange] = Object.keys(others);
  if (strange !== undefined) throw new UsageError(`${FILE} has "${strange}", which nobody knows`);
  const answer =
    typeof searxng === "string"
      ? decide(searxng, WHERE_THE_PERSON_SAYS)
      : { allowed: false as const, reason: "it is no text" };
  if (!answer.allowed || placeOf(new URL(String(searxng))) === null)
    throw new UsageError(
      `${FILE} cannot be read: "searxng" is the http or https address of the service${answer.allowed ? "" : ` (${answer.reason})`}`,
    );
  return new URL(String(searxng));
}

interface AroundWeb {
  readonly appHome: string;
  readonly contract: TaskContract;
  /** Whether somebody sits here. Only they can say yes to a host. */
  readonly hasPerson: boolean;
  readonly hosts: RunHosts;
  readonly note: (text: string) => void;
}

/** The tool of a run, or null when the run has none. Nothing is connected yet. */
export async function webOf(
  { appHome, contract, hasPerson, hosts, note }: AroundWeb,
  isOn: (flag: string) => boolean,
): Promise<RunWeb | null> {
  if (!contract.tool_classes.includes("browser") || !isOn(OWN_TOOL_FLAGS.web.flag_id)) return null;
  if (!hasPerson) {
    note("the tool web is not there, because nobody is here to allow a host");
    return null;
  }
  const [allowed, service] = [await readBrowserFile(appHome), await readSearchFile(appHome)];
  return new RunWeb({ allowed, service, hosts, company: await readCompany(appHome) });
}

export interface RunWebOptions {
  readonly allowed: Allowed;
  readonly service: URL | null;
  readonly hosts: RunHosts;
  /** The way out of the network of a company. */
  readonly company?: Company;
}

export class RunWeb implements WebDesk {
  readonly service: string | null;
  readonly allow: WebDesk["allow"];
  readonly #options: RunWebOptions;
  readonly #pages: PageReader;
  readonly #searches: PageReader;
  readonly #kept = new Map<string, ReadPage>();

  constructor(options: RunWebOptions) {
    const { allowed, service, hosts, company = {} } = options;
    this.#options = options;
    this.allow = hosts.allow;
    const target = service === null ? null : (placeOf(service)?.target ?? null);
    this.service = target;
    const name = BRAND.command;
    this.#pages = new PageReader({ ...company, allowed, mayReach: hosts.isAllowed, name });
    // A door of its own: a page that is read never gets to a place that is open only because the service stands there.
    this.#searches = new PageReader({
      ...{ ...company, allowed: WHERE_THE_PERSON_SAYS, name },
      mayReach: (one) => one === target && hosts.isAllowed(one),
    });
  }

  targetOf(place: string): string {
    return targetIn(place, this.#options.allowed, "ERR_WEB_ADDRESS");
  }

  addressOf(place: string): string {
    return new URL(addressOf(place)).href;
  }

  async read(
    url: string,
    isGoingOn: boolean,
    signal: AbortSignal,
  ): Promise<ReadPage | { readonly movedTo: string }> {
    const before = isGoingOn ? this.#kept.get(url) : undefined;
    if (before !== undefined) return before;
    return this.#asked(async () => {
      const found = await this.#pages.fetch(url, signal);
      if ("movedTo" in found) return found;
      const page = wordsOf(found);
      this.#kept.delete(url);
      this.#kept.set(url, page);
      const [oldest] = this.#kept.keys();
      if (this.#kept.size > KEPT && oldest !== undefined) this.#kept.delete(oldest);
      return page;
    });
  }

  async search(words: string, signal: AbortSignal): Promise<readonly FoundPage[]> {
    const { service } = this.#options;
    if (service === null)
      throw new ToolError("ERR_WEB_NO_SEARCH", `no search service stands in ${FILE}`, "none");
    const at = new URL(service);
    at.pathname = `${at.pathname.replace(/\/$/, "")}/search`;
    return this.#asked(async () => {
      const found = await this.#searches.fetch(at.href, signal, {
        ...{ form: { q: words, format: "json" }, accept: "application/json" },
      });
      if ("movedTo" in found || found.isCut) throw notJson(at);
      return resultsIn(found.body.toString("utf8"), at);
    }).catch((error: unknown) => {
      if (error instanceof ToolError && / with 403$/.test(error.message)) throw jsonIsOff(at);
      throw error;
    });
  }

  async close(): Promise<void> {
    await Promise.all([this.#pages.close(), this.#searches.close()]);
  }

  async #asked<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof ReaderError)) throw error;
      throw new ToolError(CODES[error.problem], error.message, "none");
    }
  }
}

const notJson = ({ host }: URL): ToolError =>
  new ToolError("ERR_WEB_SEARCH", `the search service at ${host} gave no list of results`, "none");
const jsonIsOff = ({ host }: URL): ToolError =>
  new ToolError(
    "ERR_WEB_SEARCH",
    `the search service at ${host} gives no answer to a program. In a SearXNG, "json" has to stand in search.formats of its settings`,
    "none",
  );

/** The list of a SearXNG. What is no text in it counts as empty, and a result without an address of a page is none. */
function resultsIn(body: string, at: URL): FoundPage[] {
  let told: unknown;
  try {
    told = JSON.parse(body);
  } catch {
    throw notJson(at);
  }
  const results = (told as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) throw notJson(at);
  const textOf = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
  return results.flatMap((one: { title?: unknown; url?: unknown; content?: unknown } | null) => {
    const url = textOf(one?.url);
    if (!/^https?:/i.test(url) || !URL.canParse(url) || url.length > 2_000) return [];
    return [{ title: textOf(one?.title), url: new URL(url).href, text: textOf(one?.content) }];
  });
}
