/** Literals survive Greek and English (plan 7.6, H6). The cases of `evals/contracts` say what a literal is. */
import { describe, expect, it } from "vitest";
import { findLiterals } from "../../src/literals/find.ts";
import {
  markOf,
  maskLiterals,
  restoreLiterals,
  restoreSome,
  rewriteAround,
} from "../../src/literals/mask.ts";
import { contractCases } from "../support/contracts.ts";
import { picker, randomFrom } from "../support/random.ts";

interface LiteralCase {
  readonly id: string;
  readonly text: string;
  readonly literals: readonly string[];
}

const { cases } = contractCases<{ cases: LiteralCase[] }>("literals");

/**
 * What a careless rewrite does to a text: accents go, capitals become small, spaces shrink, and signs are made the same.
 * Only the marks stay.
 */
function roughly(text: string): string {
  return text
    .split(/(@@LIT_[a-z0-9]+_[0-9]+@@)/)
    .map((part, at) =>
      at % 2 === 1
        ? part
        : part
            .normalize("NFD")
            .replace(/\p{M}/gu, "")
            .toLowerCase()
            .replace(/[ \t]+/g, " ")
            .replace(/[-–—_/\\]/g, " "),
    )
    .join("");
}

/** Everything of the text that does not lie in a literal. */
function outside(text: string): string {
  let out = "";
  let from = 0;
  for (const { start, end } of findLiterals(text)) {
    out += `${text.slice(from, start)}\u0001`;
    from = end;
  }
  return out + text.slice(from);
}

describe("every literal of the contract", () => {
  it.each(cases)("$id: $text", async ({ text, literals }) => {
    const masked = maskLiterals(text);
    expect(restoreLiterals(masked.text, masked)).toBe(text);
    const rewritten = await rewriteAround(text, roughly);
    for (const literal of literals) expect(rewritten).toContain(literal);
  });
});

describe("the parts that stay", () => {
  it("are found in one sentence of each kind", () => {
    const kinds = (text: string) =>
      findLiterals(text).map(({ start, end, kind }) => [kind, text.slice(start, end)]);
    expect(kinds("Τρέξε npm test -- --watch=false, μετά δες το src/app.ts.")).toEqual([
      ["flag", "--watch=false"],
      ["path", "src/app.ts"],
    ]);
    expect(kinds("Η fn parse_line(a, b) γύρισε -17 στις 10:30, όχι 1 500 000 €!")).toEqual([
      ["identifier", "fn parse_line(a, b)"],
      ["number", "-17"],
      ["number", "10:30"],
      ["number", "1 500 000 €"],
    ]);
    expect(kinds("Δες (https://example.com/a_(b)?x=1). Τέλος.")).toEqual([
      ["url", "https://example.com/a_(b)?x=1"],
    ]);
    expect(kinds("Don't touch it, it isn't ours; say 'no way' once.")).toEqual([
      ["quote", "'no way'"],
    ]);
    expect(kinds("Ο Σίσυφος και η Ada. Ο ήλιος δύει.")).toEqual([
      ["name", "Σίσυφος"],
      ["name", "Ada"],
    ]);
    expect(kinds("Στείλε στο build@example.com το Βιβλίο_2026.xlsx")).toEqual([
      ["identifier", "build@example.com"],
      ["path", "Βιβλίο_2026.xlsx"],
    ]);
  });

  it("are whole blocks of code, also one that is never closed", () => {
    const block = "```ts\nconst α = `x`;\n\n  return «ναι»;\n```";
    expect(outside(`πριν\n${block}\nμετά`)).toBe("πριν\n\u0001\nμετά");
    expect(outside("πριν\n~~~\nκώδικας\nχωρίς τέλος")).toBe("πριν\n\u0001");
    // A quote that holds code is one literal and not three.
    expect(outside("Είπε «τρέξε `ls -la` τώρα» χτες")).toBe("Είπε \u0001 χτες");
  });

  it("leave the words of a sentence alone", () => {
    for (const text of [
      "Δες γιατί σπάει το τεστ, χωρίς αλλαγές.",
      "Look why the test breaks, and change nothing.",
      "ναι, συνέχισε",
    ]) {
      expect(maskLiterals(text).literals).toEqual([]);
    }
  });
});

describe("mask and restore", () => {
  const PARTS = [
    "Διόρθωσε το σφάλμα",
    "please keep",
    "«μην το αγγίξεις»",
    '"Retry in 5 seconds"',
    "`total_cents`",
    "```py\nx = 1\n```",
    "```\nανοιχτό",
    "https://example.com/δρόμος?a=1&b=«2»",
    "/Users/example/shop site/index.html",
    "--no-cache",
    "1 500 000",
    "12,50 €",
    "@@LIT_abc_0@@",
    "@@LIT_abc_",
    "@@",
    "getUserById(42)",
    "🙂",
    "α\u0301",
    "\n",
    "\u0000",
    "$1 $& $$",
    "'",
    '"',
    "|",
    "\\",
    "Σίσυφος",
    "e\u0301tat",
    "\ud83d",
  ];

  it("give back 200 random Greek, English and code texts letter by letter", () => {
    let literals = 0;
    for (let seed = 1; seed <= 200; seed += 1) {
      const random = randomFrom(seed);
      const pick = picker(random);
      const text = Array.from({ length: 1 + Math.floor(random() * 14) }, () => pick(PARTS)).join(
        pick([" ", "", "\n", ", ", ". "]),
      );
      const masked = maskLiterals(text);
      expect(restoreLiterals(masked.text, masked), `seed ${seed}`).toBe(text);
      // Whoever may move the marks loses nothing either.
      const marks = masked.literals.map((_, index) => markOf(masked.nonce, index)).reverse();
      const moved = restoreLiterals(marks.join(" "), masked, { order: "free" });
      expect(moved, `seed ${seed}`).toBe(
        masked.literals
          .map((literal) => literal.text)
          .reverse()
          .join(" "),
      );
      literals += masked.literals.length;
    }
    expect(literals).toBeGreaterThan(600);
  });

  it("keep a mark that somebody wrote into the text as a literal", () => {
    const text = "Δες το @@LIT_feed_0@@ και το @@LIT_feed_1@@";
    const nonces = ["feed", "FEED", "beef"];
    const masked = maskLiterals(text, { nonce: () => nonces.shift() as string });
    expect(masked.nonce).toBe("beef");
    expect(masked.literals.map((literal) => literal.text)).toEqual([
      "@@LIT_feed_0@@",
      "@@LIT_feed_1@@",
    ]);
    expect(restoreLiterals(masked.text, masked)).toBe(text);
  });

  it("use another nonce for each text", () => {
    expect(maskLiterals("a_b").nonce).not.toBe(maskLiterals("a_b").nonce);
  });

  it("refuse a text with a lost, doubled, changed or invented mark", () => {
    const masked = maskLiterals("Βάλε --strict στο a/b.py και στο c/d.py");
    const [first, second] = [markOf(masked.nonce, 0), markOf(masked.nonce, 1)];
    const code = (text: string, restore = restoreLiterals) => {
      try {
        restore(text, masked);
        return null;
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(code(masked.text)).toBeNull();
    expect(code(masked.text.replace(second, ""))).toBe("ERR_LITERAL_LOST");
    expect(code(`${masked.text} ${first}`)).toBe("ERR_LITERAL_DOUBLED");
    expect(code(masked.text.replace(first, first.toLowerCase()))).toBe("ERR_LITERAL_DAMAGED");
    expect(code(masked.text.replace(first, first.slice(0, -1)))).toBe("ERR_LITERAL_DAMAGED");
    expect(code(masked.text.replace(first, first.replace("_0@@", "_00@@")))).toBe(
      "ERR_LITERAL_DAMAGED",
    );
    expect(code(masked.text.replace(first, markOf(masked.nonce, 7)))).toBe("ERR_LITERAL_UNKNOWN");
    // A shorter text may leave marks out and say one twice, but it may not change one.
    expect(restoreSome(`${second} και ${second}`, masked)).toBe("a/b.py και a/b.py");
    expect(code(first.toLowerCase(), restoreSome)).toBe("ERR_LITERAL_DAMAGED");
    expect(code(markOf(masked.nonce, 7), restoreSome)).toBe("ERR_LITERAL_UNKNOWN");
  });

  it("refuse a moved mark, unless the caller allows another order", () => {
    const masked = maskLiterals("Αντέγραψε το src/a.py στο src/b.py");
    const [from, to] = [markOf(masked.nonce, 0), markOf(masked.nonce, 1)];
    const swapped = `Copy ${to} to ${from}`;
    expect(() => restoreLiterals(swapped, masked)).toThrow(
      expect.objectContaining({ code: "ERR_LITERAL_MOVED" }),
    );
    expect(restoreLiterals(swapped, masked, { order: "free" })).toBe("Copy src/b.py to src/a.py");
  });

  it("refuse a text that writes something onto a mark, which would be another number or path", () => {
    const masked = maskLiterals("Βάλε 12 στο src/a.py, και (3)");
    const [number, path] = [markOf(masked.nonce, 0), markOf(masked.nonce, 1)];
    for (const [mark, touched] of [
      [number, `${number}0`],
      [number, `-${number}`],
      [number, `${number}.5`],
      [path, `old/${path}`],
      [path, `${path}x`],
    ] as const) {
      const text = masked.text.replace(mark, touched);
      for (const restore of [restoreLiterals, restoreSome]) {
        expect(() => restore(text, masked), touched).toThrow(
          expect.objectContaining({ code: "ERR_LITERAL_DAMAGED" }),
        );
      }
    }
    expect(restoreLiterals(`${masked.text}.`, masked)).toBe("Βάλε 12 στο src/a.py, και (3).");
    // What was one word before stays one: a mark beside a letter is no damage when the text had it so.
    const joined = maskLiterals("τα `foo`s");
    expect(restoreLiterals(joined.text, joined)).toBe("τα `foo`s");
  });

  it("do not grow slower than the text, whatever it holds", () => {
    const size = 400_000;
    for (const piece of [
      "a",
      "«",
      '"',
      "'",
      "`",
      "/a",
      "a.",
      "a:",
      "a_",
      "|a",
      "1 ",
      "$",
      "(",
      "a(",
      "@@LIT_",
      "```\n",
      "Α",
      "-",
      "~/",
      "a-",
      "\\",
      "http://a)",
      "x_)",
    ]) {
      const text = piece.repeat(Math.ceil(size / piece.length));
      const began = performance.now();
      const masked = maskLiterals(text);
      expect(restoreLiterals(masked.text, masked) === text, piece).toBe(true);
      expect(performance.now() - began, piece).toBeLessThan(4_000);
    }
  });
});
