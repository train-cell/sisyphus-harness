/**
 * `web`: reads one page of the internet as text and asks the search service of the person (plan §7.2 "Deferred tools", §6.2). No browser
 * starts for it. Every host is asked about as for `browser`, and a yes for one of the two tools counts for the other. What comes back is the
 * text of strangers, in the same frame.
 */
import { ToolError } from "../errors.ts";
import { written } from "../text.ts";
import type { Outcome, Tool } from "../tool.ts";
import { type BrowserDesk, framed, type ReadPage, readText, requestFor } from "./browser.ts";
import { HARNESS, numbered } from "./memory.ts";

const MOST_RESULTS = 10;
const MOST_TITLE = 200;
const MOST_SAID = 400;
const MOST_WORDS = 400;
/** The reader itself gives up before this. */
const LONGEST_MS = 60_000;

export interface FoundPage {
  readonly title: string;
  readonly url: string;
  readonly text: string;
}

/** The pages of one run. A problem is a `ToolError`. */
export interface WebDesk extends Pick<BrowserDesk, "targetOf" | "addressOf" | "allow"> {
  /** The search service that the person has written down, as the kernel is asked about it, or null without one. */
  readonly service: string | null;
  /** `isGoingOn`: the next part of a page that was read before. It is not asked for again. */
  read(
    url: string,
    isGoingOn: boolean,
    signal: AbortSignal,
  ): Promise<ReadPage | { readonly movedTo: string }>;
  search(words: string, signal: AbortSignal): Promise<readonly FoundPage[]>;
}

export function webTool(desk: WebDesk): Tool {
  const { service } = desk;
  const searches = service !== null;
  return {
    name: "web",
    source: HARNESS,
    toolClass: "browser",
    changes: false,
    line: `Reads a web page as text${searches ? " and searches the web" : ""} (web, internet, url, ${searches ? "search, αναζήτηση, " : ""}ιστοσελίδα)`,
    description: [
      "`read` gives the words and links of the page at `url`. Its scripts do not run, so a page that is made by them comes back almost empty.",
      ...(searches ? ["`search` asks a search service for `words`."] : []),
      "The person is asked about each host, once in a run. It cannot sign in, send a form or download.",
    ].join(" "),
    parameters: {
      type: "object",
      properties: {
        do: { type: "string", enum: searches ? ["read", "search"] : ["read"] },
        url: { type: "string", minLength: 1, maxLength: 4_000, description: "For read" },
        from: { type: "integer", minimum: 0, description: "For read: the letter to begin at" },
        ...(searches
          ? {
              words: {
                type: "string",
                minLength: 1,
                maxLength: MOST_WORDS,
                description: "For search",
              },
            }
          : {}),
      },
      required: ["do"],
      additionalProperties: false,
    },
    limits: { timeoutMs: LONGEST_MS },
    async asks({ do: what, url, words }) {
      if (what === "search" && service !== null) {
        if (typeof words !== "string" || words.trim() === "")
          throw new ToolError("ERR_TOOL_ARGUMENTS", "web: search needs words", "none");
        return [requestFor(service)];
      }
      if (typeof url !== "string")
        throw new ToolError("ERR_TOOL_ARGUMENTS", "web: read needs a url", "none");
      return [requestFor(desk.targetOf(url))];
    },
    async prepare(values, _context, asks) {
      const targets = asks.flatMap(({ target }) => target ?? []);
      if (values.do === "search") {
        const words = String(values.words);
        // A sign that nobody sees is taken out of a question without a word, and it would be sent all the same. So each of them is written out.
        const shown = written(JSON.stringify(words), numbered);
        return {
          summary: `let this run send words to your search service at ${targets.join(", ")} until the run ends. It sends ${shown}`,
          effects: [],
          async run({ signal }) {
            desk.allow(targets);
            return foundText(await desk.search(words, signal));
          },
        };
      }
      const address = desk.addressOf(String(values.url));
      const from = Number(values.from ?? 0);
      return {
        // The host comes before the address, which the model writes: it can be long, and it can look like words of ours.
        summary: `let this run read pages of ${targets.join(", ")} until the run ends: what it writes into an address is sent there. It reads ${address}`,
        effects: [],
        async run({ signal }) {
          desk.allow(targets);
          const page = await desk.read(address, from > 0, signal);
          return "movedTo" in page ? movedText(page.movedTo) : readText(page, from);
        },
      };
    },
  };
}

function movedText(moved_to: string): Outcome {
  const { text } = framed({ moved_to });
  return {
    ok: false,
    code: "ERR_WEB_MOVED",
    text: `The page has moved to a host that nobody has allowed yet. Read the new address when it is the right one.\n${text}`,
    effect: "none",
  };
}

const first = (text: string, most: number): string => {
  const letters = [...text];
  return letters.length <= most ? text : `${letters.slice(0, most).join("")}…`;
};

function foundText(found: readonly FoundPage[]): Outcome {
  const results = found.slice(0, MOST_RESULTS).map(({ title, url, text }) => ({
    ...{ title: first(title, MOST_TITLE), url, text: first(text, MOST_SAID) },
  }));
  const left = found.length - results.length;
  return framed({ results, ...(left > 0 ? { more: left } : {}) });
}
