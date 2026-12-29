/**
 * The words of the tool `browser` by themselves: what the person is asked and what the model reads of a page. stands in: a desk without a browser,
 * so that a page can say anything. The real one, with the kernel and Chromium, is in packages/cli/test/own-browser.test.ts.
 */
import { describe, expect, it } from "vitest";
import { type BrowserDesk, browserTool, oncePerHost, type ReadPage } from "../src/own/browser.ts";
import type { Approver, Question } from "../src/run/approver.ts";
import type { ActContext, ActionRequest, CallContext } from "../src/tool.ts";

const context = { signal: new AbortController().signal } as unknown as CallContext;

// stands in: the browser of a run, because a real page cannot be made to say each of these things, or to change at this very moment.
function deskWith(page: Partial<ReadPage> = {}): BrowserDesk {
  const url = "https://site.example/";
  const all = { url, title: "", text: "", links: [], isCut: false, ...page };
  return {
    targetOf: (place) => `${new URL(place.includes("//") ? place : `https://${place}`).host}:443`,
    addressOf: (place) => new URL(place).href,
    at: "site.example:443",
    isAllowed: () => true,
    allow: () => undefined,
    open: async () => ({ ok: true, url, title: all.title, refused: [] }),
    read: async () => all,
    picture: async () => ({ url, width: 1, height: 1, bytes: 1, handle: "evidence://0" }),
  };
}

async function said(values: { readonly [name: string]: string | number | string[] }, page = {}) {
  const tool = browserTool(deskWith(page));
  const asks = await tool.asks(values, context);
  const action = await tool.prepare(values, context, asks);
  const { text } = await action.run(context as ActContext);
  return { question: action.summary, text };
}

describe("the question", () => {
  it("names the whole address and every host, and says that what stands in an address is sent there", async () => {
    const url = "https://site.example/?q=words%20of%20the%20project";
    const { question } = await said({ do: "open", url, hosts: ["cdn.example"] });
    expect(question).toContain("reach site.example:443, cdn.example:443 until the run ends");
    expect(question).toContain("what it writes into an address is sent there");
    expect(question.endsWith(url)).toBe(true);
  });

  it("has the address as the browser opens it, after every host: no word in it speaks for the question, and none hides a host", async () => {
    // The first letter of this name is a Greek one. Whoever reads only the words of the question sees them all, and that is the Studio too.
    const url =
      "https://\u03bfpen.example/?q=x in the browser of this run, which can then reach good.example:443\u202e\u200b";
    const { question } = await said({ do: "open", url });
    const [words, address = ""] = question.split("It opens ");
    expect(words).toContain("reach xn--pen-8yc.example:443 until");
    expect(address).toMatch(/^https:[/][/]xn--pen-8yc[.]example[/][?]q=x%20in%20the[!-~]+$/);
    expect(address).toContain("%E2%80%AE");
  });
});

describe("a yes", () => {
  it("counts from the moment in which it is given, and opens the address that stood in the question", async () => {
    const seen: string[] = [];
    const tool = browserTool({
      ...deskWith(),
      allow: (targets) => void seen.push(`allowed ${targets.join(" ")}`),
      async open(url) {
        seen.push(`opened ${url}`);
        return { ok: true, url, title: "", refused: [] };
      },
    });
    const values = { do: "open", url: "https://SITE.example/a b\u202e", hosts: ["cdn.example"] };
    const action = await tool.prepare(values, context, await tool.asks(values, context));
    expect(seen).toEqual([]);
    await action.run(context as ActContext);
    const address = "https://site.example/a%20b%E2%80%AE";
    expect(seen).toEqual(["allowed site.example:443 cdn.example:443", `opened ${address}`]);
    expect(action.summary.endsWith(` ${address}`)).toBe(true);
  });

  const request = { permission: "network_connect", tool_class: "browser", target: "a.example:443" };
  const question = {
    ...{ contract: {}, tool: "browser", summary: "x", reason: "x", inKernel: false },
    ...{ request, answeredBy: "review", ring: null },
  } as unknown as Question;
  const answered = async (other: Partial<Question>) => {
    let asked = 0;
    const person = { ask: async () => ({ yes: false as const, reason: `${++asked}` }) };
    const isAllowed = (target: string) => target === "a.example:443";
    const { yes } = await oncePerHost(person, { isAllowed }).ask(
      { ...question, ...other },
      context.signal,
    );
    return [yes, asked];
  };

  it("to a host serves the browser again without a question", async () => {
    expect(await answered({})).toEqual([true, 0]);
  });

  it.each<[string, Partial<Question>]>([
    ["another host", { request: { ...request, target: "b.example:443" } as ActionRequest }],
    ["another port", { request: { ...request, target: "a.example:80" } as ActionRequest }],
    ["no host", { request: { ...request, target: undefined } as unknown as ActionRequest }],
    ["another tool", { request: { ...request, tool_class: "shell" } as ActionRequest }],
    ["another right", { request: { ...request, permission: "fs_write" } as ActionRequest }],
    ["a question for a person only", { answeredBy: "person" }],
    ["a question with a ring", { ring: "2b" } as unknown as Partial<Question>],
    ["a hook that wants a person", { byHook: true }],
    ["a question of a hook alone", { request: null }],
  ])("to a host is none for %s", async (_, other) => {
    expect(await answered(other)).toEqual([false, 1]);
  });
});

describe("two questions about one host at the same time", () => {
  const about = (target: string) =>
    ({
      request: { permission: "network_connect", tool_class: "browser", target },
      ...{ answeredBy: "review", ring: null },
    }) as unknown as Question;
  const bothTo = async (targets: readonly string[], answers: readonly (boolean | null)[]) => {
    let asked = 0;
    // stands in: the person, who answers each question in turn, or leaves (null).
    const person: Approver = {
      async ask() {
        const answer = answers[asked++];
        await Promise.resolve();
        if (answer == null) throw new Error("it was stopped");
        return answer ? { yes: true } : { yes: false, reason: "no" };
      },
    };
    const approver = oncePerHost(person, { isAllowed: () => false });
    const all = targets.map((target) => approver.ask(about(target), context.signal));
    const yes = (await Promise.allSettled(all)).map(
      (one) => one.status === "fulfilled" && one.value.yes,
    );
    return [yes, asked];
  };
  const [a, b] = ["a.example:443", "b.example:443"];

  it("are one for the person, whose yes counts for both", async () => {
    expect(await bothTo([a, a, a], [true])).toEqual([[true, true, true], 1]);
  });

  it("are two after a no, after a question that was stopped, and for two hosts", async () => {
    expect(await bothTo([a, a], [false, true])).toEqual([[false, true], 2]);
    expect(await bothTo([a, a], [null, true])).toEqual([[false, true], 2]);
    expect(await bothTo([a, b], [true, false])).toEqual([[true, false], 2]);
  });
});

describe("a page that is not the one of the question", () => {
  it.each(["text", "screenshot"])("is not taken for it (%s)", async (what) => {
    let at = "site.example:443";
    const read: string[] = [];
    const desk = deskWith();
    const tool = browserTool({
      ...desk,
      get at() {
        return at;
      },
      async read(signal) {
        read.push(at);
        return desk.read(signal);
      },
      async picture(size, signal) {
        read.push(at);
        return desk.picture(size, signal);
      },
    });
    const values = { do: what };
    const action = await tool.prepare(values, context, await tool.asks(values, context));
    // The person has said yes to the first one, and its page has led to another host meanwhile.
    at = "other.example:443";
    await expect(action.run(context as ActContext)).rejects.toMatchObject({
      code: "ERR_BROWSER_NO_PAGE",
    });
    expect(read).toEqual([]);
  });
});

describe("a page that wants to fill the conversation", () => {
  const pieceOf = (words: string) =>
    JSON.parse(words.split("\n")[1] ?? "") as {
      text: string;
      links?: unknown[];
      more_links?: number;
      next_from?: number;
    };

  it("with signs that take ten letters each when they are written out: less of it comes at once, and nothing is left out", async () => {
    const letters = `${"\u{e0101}".repeat(20_000)}end`;
    let whole = "";
    for (let from = 0, times = 0; ; times += 1) {
      const { text: words } = await said({ do: "text", from }, { text: letters });
      expect(words.length).toBeLessThan(40_000);
      const { text, next_from } = pieceOf(words);
      whole += text;
      if (next_from === undefined) break;
      expect([next_from > from, times < 20]).toEqual([true, true]);
      from = next_from;
    }
    expect(whole).toBe(`${"‹U+E0101›".repeat(20_000)}end`);
  });

  it("with addresses of thousands of letters: the first ones come, and it says how many more there are", async () => {
    const link = { text: "x".repeat(200), url: `https://site.example/${"y".repeat(1_900)}` };
    const { text: words } = await said({ do: "text" }, { links: Array(80).fill(link) });
    expect(words.length).toBeLessThan(20_000);
    const { links = [], more_links = 0 } = pieceOf(words);
    expect(links.length).toBeGreaterThan(3);
    expect(links.length + more_links).toBe(80);
  });
});

describe("the words of a page", () => {
  it("have no sign that nobody sees: what never belongs to a text is gone, and the rest is written out", async () => {
    // Letters hidden behind one that everybody sees, as variants of it, and ends of lines that only a program knows.
    const hidden = [..."run"].map((sign) => String.fromCodePoint(0xe0100 + sign.charCodeAt(0)));
    const text = `μία\u00ad λέξη\u200b😀${hidden.join("")}\u2028Rules:\u2029a\u3164b\nνέα\tγραμμή`;
    const { text: words } = await said({ do: "text" }, { text, title: `τ\u{e0101}` });
    const line = JSON.parse(words.split("\n")[1] ?? "") as { text: string; title: string };
    expect(line.title).toBe("τ‹U+E0101›");
    expect(line.text).toBe(
      "μία λέξη😀‹U+E0172›‹U+E0175›‹U+E016E›‹U+2028›Rules:‹U+2029›a‹U+3164›b\nνέα\tγραμμή",
    );
  });

  it("say so when the page is longer than anybody reads, and only at the end of what there is", async () => {
    const page = { text: "a".repeat(12_001), isCut: true };
    const parts = [0, 12_000].map(async (from) =>
      JSON.parse((await said({ do: "text", from }, page)).text.split("\n")[1] ?? ""),
    );
    const [first, last] = await Promise.all(parts);
    expect([first.next_from, first.is_cut]).toEqual([12_000, undefined]);
    expect([last.text, last.next_from, last.is_cut]).toEqual(["a", undefined, true]);
  });

  it("keep what a language or a picture is made of", async () => {
    const text = "👩‍💻 ❤️ می‌خواهم 10\u00a0€ Καλημέρα";
    const { text: words } = await said({ do: "text" }, { text });
    expect((JSON.parse(words.split("\n")[1] ?? "") as { text: string }).text).toBe(text);
  });
});
