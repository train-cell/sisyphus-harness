import { describe, expect, it } from "vitest";
import { neutral, refusalOf } from "../../src/learning/guard.ts";
import type { Lesson } from "../../src/learning/lesson.ts";

/** Stands for the redaction of the tools: it knows one shape of a key. */
const KEY = ["sk", "live", "A".repeat(24)].join("-");
const redact = (text: string) => text.replaceAll(/sk-live-A+/g, "[secret]");

const lesson = (term: string, more: Partial<Lesson> = {}): Lesson => ({
  language: "en",
  expects: [{ kind: "avoids", term, places: ["command"], but: null }],
  when: null,
  ...more,
});
const given = (term: string, said = `Do not use ${term}.`, more: Partial<Lesson> = {}) =>
  refusalOf({ lesson: lesson(term, more), said, span: "always", request: null }, redact);

describe("what never enters a proposal", () => {
  it.each(["npm", "pytest -x", "config/app.toml", "σελίδα", "@types/node", "3.12", "React"])(
    "lets %s pass",
    (term) => {
      expect(given(term)).toBeNull();
    },
  );

  it.each([
    ["2026-03-02", "one_time"],
    ["4711", "one_time"],
    ["3f2a9c1be0d7", "one_time"],
    ["/tmp/run-17/out.txt", "one_time"],
    ["x", "too_vague"],
    ["a`b", "too_vague"],
    [KEY, "secret"],
    [`--password=${"x".repeat(9)}`, "secret"],
    ["someone@example.com", "personal"],
    ["+1 555 555 0100", "personal"],
    ["/Users/example/notes", "personal"],
    ["10.0.0.17", "personal"],
    [`GR16${"0".repeat(23)}`, "personal"],
    ["https://intern.example.com/x", "personal"],
    ["notes/private/plan.md", "private"],
    ["Private/plan.md", "private"],
  ])("refuses %s as %s", (term, why) => {
    expect(given(term)).toBe(why);
  });

  it.each([
    ["Send it to Nikos, not to Maria.", "Maria"],
    ["Στείλ' το στον Νίκο, όχι στη Μαρία.", "Μαρία"],
    ["Με λένε Μαρία, όχι Άννα.", "Άννα"],
    ["My name is Ann, not Anna.", "Anna"],
    ["Πες Γιώργο και όχι Γιωργάκη.", "Γιωργάκη"],
  ])("takes no name of a person: %s", (said, term) => {
    expect(given(term, said)).toBe("personal");
  });

  it("looks at the case and at the request too, and at a message with a mark for private", () => {
    expect(given("npm", "x", { when: "When you write to someone@example.com" })).toBe("personal");
    expect(given("npm", "όχι npm #noai")).toBe("private");
    expect(given("npm", "ai: false\nnot npm")).toBe("private");
    const asked = { lesson: lesson("npm"), said: "x", span: "request" as const };
    expect(refusalOf({ ...asked, request: "Γράψε στη Μαρία." }, redact)).toBe("personal");
    expect(refusalOf({ ...asked, request: "Explain it.".repeat(40) }, redact)).toBe("one_time");
    expect(refusalOf({ ...asked, request: "Explain the loop." }, redact)).toBeNull();
  });

  it("refuses what holds for one time only", () => {
    const once = { lesson: lesson("npm"), said: "x", request: null, span: "once" as const };
    expect(refusalOf(once, redact)).toBe("one_time");
  });
});

describe("the example of a test", () => {
  it("has other words in the place of an address, a number and a home", () => {
    // Made here, so that no file has a home or an address that could be somebody's.
    const mail = ["someone.else", "mail.test"].join("@");
    const home = ["", "Users", "other", "x.md"].join("/");
    const given = `Write to ${mail}, call +1 555 555 0111, see ${home}`;
    expect(neutral(given, redact)).toBe(
      "Write to someone@example.com, call +1 555 555 0100, see /Users/example/x.md",
    );
    expect(neutral("Εγκατάστησε τις εξαρτήσεις.", redact)).toBe("Εγκατάστησε τις εξαρτήσεις.");
  });

  it("is missing when it cannot be made clean", () => {
    expect(neutral(`Use the key ${KEY}`, redact)).toBeNull();
    expect(neutral("Γράψε στη Μαρία ότι αργώ.", redact)).toBeNull();
    expect(neutral("Σύνοψη του private/plan.md #noai", redact)).toBeNull();
    expect(neutral("  ", redact)).toBeNull();
    expect(neutral("x".repeat(5_000), redact)).toBeNull();
  });
});
