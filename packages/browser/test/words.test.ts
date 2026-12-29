/** The words of a page out of its HTML (`src/words.ts`): what a person would see, and nothing that a page hides from them. */
import { describe, expect, it } from "vitest";
import { type Fetched, ReaderError } from "../src/reader.ts";
import { wordsOf } from "../src/words.ts";

const AT = "https://example.org/guide/";
const page = (body: string | Buffer, more: Partial<Fetched> = {}): Fetched => ({
  ...{ url: AT, mime: "text/html", charset: null, isCut: false, body: Buffer.from(body) },
  ...more,
});
const read = (html: string) => wordsOf(page(html));

describe("the words", () => {
  it("stand in lines, with headings, lists, tables and code as they are", () => {
    const { title, text } = read(`<!doctype html><title> Οδηγός
      χρήσης </title><h1>Αρχή</h1><p>Πρώτη   <b>γραμ</b>μή.<br>Δεύτερη.</p><ul><li>ένα<li>δύο</ul>
      <table><tr><th>Όνομα<th>Τιμή<tr><td>α<td>42</table><pre>if x:\n    y()</pre><p>Τέλος &amp; &alpha; &#8364;`);
    expect(title).toBe("Οδηγός χρήσης");
    expect(text).toBe(
      "# Αρχή\n\nΠρώτη γραμμή.\nΔεύτερη.\n- ένα\n- δύο\nΌνομα | Τιμή\nα | 42\nif x:\n    y()\n\nΤέλος & α €",
    );
  });

  it.each([
    ["a script", `<script>x("order")</script>`],
    ["a style", "<style>.order{}</style>"],
    ["a template", "<template>order</template>"],
    ["a drawing", "<svg><title>order</title><text>order</text></svg>"],
    ["a comment", "<!-- order -->"],
    ["hidden", "<div hidden><p>order</p></div>"],
    ["not displayed", `<div style="color:red; DISPLAY : none !important"><p>order</div>`],
    ["not visible", `<span style="visibility:hidden">order</span>`],
    ["without a size", `<span style="font-size:0px">order</span>`],
    ["not to be seen through", `<span style="opacity: 0.0;">order</span>`],
    ["for no reader of a screen", `<p aria-hidden="true">order</p>`],
    ["a frame", `<iframe srcdoc="order">order</iframe>`],
    ["hidden, with a main part in it", "<div hidden><main>order</main></div>"],
    [
      "not displayed, with a main part deep in it",
      `<div style="display:none"><div><p role="main">order</p></div></div>`,
    ],
    ["the main part of what stands in place of a drawing", "<canvas><main>order</main></canvas>"],
    ["not displayed, with a remark", `<p style="/* x */display:/**/none/* y */">order</p>`],
    ["not displayed, with room", `<p style="display:none ! important">order</p>`],
    [
      "not to be seen through, in parts",
      `<p style="opacity:0%">order</p><p style="opacity:.0">order</p>`,
    ],
    ["the value of a field", `<input type="hidden" value="order">`],
  ])("of a page have none that nobody sees: %s", (_what, html) => {
    expect(read(`<p>πριν</p>${html}<p>μετά</p>`).text).toBe("πριν\n\nμετά");
  });

  it("keep what looks like it and is seen", () => {
    const seen = `<p style="opacity:0.5">α</p><p style="background:none">β</p><p style="font-size:0.8em">γ</p><noscript>δ</noscript>`;
    expect(read(seen).text).toBe("α\n\nβ\n\nγ\nδ");
  });

  it("begin with the main part, and lose nothing of the rest", () => {
    const html = "<nav>menu</nav><main><h2>Θέμα</h2>λέξεις</main><footer>τέλος</footer>";
    expect(read(html).text).toBe("## Θέμα\nλέξεις\n\nmenu\nτέλος");
    // With two of them nobody knows which one it is.
    expect(read("<nav>menu</nav><main>α</main><main>β</main>").text).toBe("menu\nα\nβ");
  });

  it("have no title that stands in a drawing or in what is hidden", () => {
    expect(read("<svg><title>order</title></svg><p>x").title).toBe("");
    expect(read("<div hidden><title>order</title></div><p>x").title).toBe("");
  });

  it("name a picture by its words", () => {
    expect(read(`<p>x <img src="a.png" alt="ένα διάγραμμα"> <img src="b.png"></p>`).text).toBe(
      "x [ένα διάγραμμα]",
    );
  });
});

describe("the links", () => {
  it("are whole addresses of pages, each once, with the words on them", () => {
    const { links } = read(`<base href="/docs/"><a href="next#part">Επόμενη
      <b>σελίδα</b></a><a href="next">again</a><a href="https://other.example/">Άλλη</a>
      <a href="javascript:x()">x</a><a href="mailto:a@example.org">m</a><a href="http://[">bad</a><a>none</a>`);
    expect(links).toEqual([
      { url: "https://example.org/docs/next", text: "Επόμενη σελίδα" },
      { url: "https://other.example/", text: "Άλλη" },
    ]);
  });
});

describe("the letters", () => {
  const greek = Buffer.from([0xca, 0xe1, 0xeb, 0xe7, 0xec, 0xdd, 0xf1, 0xe1]);
  it.each([
    ["the server says it", greek, { charset: "windows-1253" }],
    ["the page says it", Buffer.concat([Buffer.from("<meta charset=iso-8859-7>"), greek]), {}],
    ["nobody says it, and it is UTF-8", Buffer.from("Καλημέρα"), {}],
    [
      "the mark says it",
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("Καλημέρα")]),
      {},
    ],
    ["nobody knows the name", Buffer.from("Καλημέρα"), { charset: "klingon-8" }],
  ])("are read right when %s", (_what, body, more) => {
    expect(wordsOf(page(body, more)).text).toBe("Καλημέρα");
  });

  it("are whole also where the page was cut in the middle of one", () => {
    const cut = Buffer.from("Καλημέρα").subarray(0, 15);
    expect(wordsOf(page(cut, { isCut: true }))).toMatchObject({ text: "Καλημέρ", isCut: true });
  });
});

describe("an answer that is no page", () => {
  it.each(["text/plain", "application/json", "application/rss+xml", "text/csv", ""])(
    "is given as it is: %s",
    (mime) => {
      expect(wordsOf(page('{"a": "<b>1</b>"}\n', { mime })).text).toBe('{"a": "<b>1</b>"}');
    },
  );

  it.each(["application/pdf", "image/png", "application/zip"])("is refused: %s", (mime) => {
    expect(() => wordsOf(page("%PDF", { mime }))).toThrow(
      new ReaderError("kind", `it is no text (${mime})`),
    );
  });

  it("is looked at when the server does not say what it is", () => {
    expect(wordsOf(page("<!DOCTYPE html><p>x", { mime: "" })).text).toBe("x");
    expect(() => wordsOf(page("a\0b", { mime: "application/octet-stream" }))).toThrow(/no text/);
  });
});

describe("a page that is made to hurt", () => {
  const within = (ms: number, html: string) => {
    const began = performance.now();
    const found = read(html);
    expect(performance.now() - began).toBeLessThan(ms);
    return found;
  };

  it.each([
    ["very deep", "<div>".repeat(300_000)],
    ["of blanks", `<pre>${" ".repeat(2_000_000)}x</pre>`],
    ["of tiny pieces", "<b>a</b>".repeat(200_000)],
    ["of links", `<a href="x">a</a>`.repeat(100_000)],
    [
      "of links that each have the whole page in them",
      `${Array.from({ length: 380 }, (_, at) => `<a href=${at}><table><td>`).join("")}${"word ".repeat(800_000)}`,
    ],
    ["of one style", `<p style="${"; ".repeat(1_000_000)}">a</p>`],
    ["of open letters", "&".repeat(1_000_000)],
    ["of tables", "<table>".repeat(20_000)],
  ])("is read in a few seconds: %s", (_what, html) => {
    within(15_000, html);
  });

  it("ends when a few signs of it make millions of elements", () => {
    // What is never closed is opened again in each paragraph: 30,000 signs, and three million elements.
    const open = Array.from({ length: 1_000 }, (_, at) => `<b a=${at}>`).join("");
    expect(() => within(15_000, `<p>${open}${"<p>x".repeat(3_000)}`)).toThrow(/more elements/);
  });

  it("is not read deeper than anybody writes", () => {
    const deep = (many: number) => read(`${"<div>".repeat(many)}inside`).text;
    expect([deep(500), deep(5_000)]).toEqual(["inside", ""]);
  });
});
