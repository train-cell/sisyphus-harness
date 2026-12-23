import { describe, expect, it } from "vitest";
import { asksQuestion } from "../src/demo/question.ts";

describe("does an answer ask something", () => {
  it.each([
    ["Greek with ;", "Ποιο από τα δύο;"],
    ["Greek with ; before more text", "Ποιο από τα δύο; Δεν άλλαξα τίποτα."],
    ["Greek with U+037E", "Ποιο από τα δύο\u037e"],
    ["Greek that ends in an English name", "Εννοείς το work/notes-api;"],
    ["Greek in quotes", "Ρώτησα «ποιο;»"],
    ["English", "Which one do you mean?"],
    ["mixed, with the English mark", "Ποιο project;? Which one?"],
  ])("yes: %s", (_title, text) => {
    expect(asksQuestion(text)).toBe(true);
  });

  it.each([
    ["a Greek statement", "Διόρθωσα και τα δύο."],
    ["an English sentence with ;", "I fixed both; the tests pass."],
    ["an English part with ; after Greek", "Έτοιμο. I fixed it; done."],
    ["code with ;", "Έβαλα το `return items;` στη θέση του."],
    ["a code block with ; and ?", "Άλλαξα:\n```\nconst α = b ? c : d;\n```\nΤέλος."],
    ["a web address", "Δες το http://127.0.0.1/a?b=1 για λεπτομέρειες."],
    ["nothing", ""],
  ])("no: %s", (_title, text) => {
    expect(asksQuestion(text)).toBe(false);
  });
});
