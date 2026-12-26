/**
 * The words of the tool `browser` by themselves: what the person is asked and what the model reads of a page. stands in: a desk without a browser,
 * so that a page can say anything. The real one, with the kernel and Chromium, is in packages/cli/test/own-browser.test.ts.
 */
import { describe, expect, it } from "vitest";
import { type BrowserDesk, browserTool, type ReadPage } from "../src/own/browser.ts";
import type { ActContext, CallContext } from "../src/tool.ts";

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

  it("keep what a language or a picture is made of", async () => {
    const text = "👩‍💻 ❤️ می‌خواهم 10\u00a0€ Καλημέρα";
    const { text: words } = await said({ do: "text" }, { text });
    expect((JSON.parse(words.split("\n")[1] ?? "") as { text: string }).text).toBe(text);
  });
});
