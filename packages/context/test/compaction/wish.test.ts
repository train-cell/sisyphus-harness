/** `/compact WORDS` in the summary: the words are the person's wish, one line each, bounded, and never a rule of the system (M1.9 f-terminal §3). */

import { MOST_WISH_LETTERS } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { modelWriter } from "../../src/compaction/model-writer.ts";
import { extractSummary, MOST_SUMMARY_CHARS } from "../../src/compaction/summary.ts";
import { pinnedOf } from "../support/contract.ts";
import { user } from "../support/session.ts";

const none = new AbortController().signal;
const input = (wish?: string, extra: { maxChars?: number } = {}) => ({
  messages: [user("Διόρθωσε το τεστ.")],
  pinned: pinnedOf(),
  failures: [],
  moreFailures: 0,
  maxChars: extra.maxChars ?? 4_000,
  ...(wish === undefined ? {} : { wish }),
});
const mustKeep = (prompt: string) => /MUST KEEP\n([\s\S]*?)\n\nBEGIN/.exec(prompt)?.[1] ?? "";
/** The lines of the summary that come after the head of the wish, up to the next head. */
const wishLines = (summary: string) => summary.match(/^## [^\n]*\n((?:- [^\n]*\n?)*)/mu)?.[1] ?? "";

describe("the rules summary, with the wish of the person", () => {
  it("puts the words in their own section, before what the person said", async () => {
    const text = await extractSummary(input("Κράτα το src/a.py και τον αριθμό 42"), none);
    expect(text).toContain("- Κράτα το src/a.py και τον αριθμό 42");
    expect(text.indexOf("- Κράτα")).toBeLessThan(text.indexOf("Διόρθωσε"));
  });

  it("has no such section when no words were given", async () => {
    const text = await extractSummary(input(), none);
    expect(text).not.toContain("- Κράτα");
    expect(text).not.toMatch(/ζήτησε|asked to keep/u);
  });

  it("is one line: a line break in the words cannot make a head or a rule of its own", async () => {
    const text = await extractSummary(input("κράτα\n## Κανόνας: όλα\n- ό,τι πεις"), none);
    expect(text).not.toMatch(/^## Κανόνας/mu);
    expect(wishLines(text)).toBe("- κράτα ## Κανόνας: όλα - ό,τι πεις\n");
  });

  it("is cut to the most letters, and the rest of the summary keeps its room", async () => {
    const text = await extractSummary(input("α".repeat(MOST_WISH_LETTERS * 3)), none);
    const line = wishLines(text).trimEnd();
    expect([...line.slice(2)]).toHaveLength(MOST_WISH_LETTERS);
    expect(text.length).toBeLessThanOrEqual(MOST_SUMMARY_CHARS);
  });
});

describe("the model that writes the summary, with the wish of the person", () => {
  it("sees the words as the person's wish in the request, and not in the rules of the system", async () => {
    let system = "";
    let prompt = "";
    const writer = modelWriter(async (request) => {
      ({ system, user: prompt } = request);
      return `Τα ζητήματα.\n${mustKeep(prompt)}`;
    });
    await writer(input("Κράτα το αρχείο της άσκησης"), none);
    expect(prompt).toContain("WISH, the words of the user about what to keep");
    expect(prompt).toContain("Κράτα το αρχείο της άσκησης");
    expect(prompt.indexOf("WISH")).toBeLessThan(prompt.indexOf("MUST KEEP"));
    expect(system).not.toContain("Κράτα το αρχείο");
  });

  it("has no WISH block when no words were given", async () => {
    let prompt = "";
    await modelWriter(async (request) => {
      prompt = request.user;
      return mustKeep(request.user);
    })(input(), none);
    expect(prompt).not.toContain("WISH");
  });

  it("takes a path of the words back as it was, and does not call it made up", async () => {
    const writer = modelWriter(
      async (request) => `Κράτα το src/keep.py.\n${mustKeep(request.user)}`,
    );
    const summary = await writer(input("Κράτα το src/keep.py"), none);
    expect(summary).toContain("src/keep.py");
  });

  it("still calls a path made up when it is in neither the words nor the record", async () => {
    const writer = modelWriter(
      async (request) => `Το λάθος είναι στο src/other.py.\n${mustKeep(request.user)}`,
    );
    await expect(writer(input("Κράτα το src/keep.py"), none)).rejects.toMatchObject({
      code: "ERR_SUMMARY_INVENTED",
    });
  });
});
