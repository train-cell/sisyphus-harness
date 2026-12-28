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
    ["~/clients/some-case/bin/tool", "personal"],
    ["/Volumes/Work/some-case/tool", "personal"],
    ["John Smith", "personal"],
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
    for (const when of [
      "When you write to John Smith",
      "when Anna asks",
      "Όταν γράφεις στη μαρία",
      "When working in ~/clients/some-case",
    ]) {
      expect(given("npm", "x", { when }), when).toBe("personal");
    }
    for (const when of ["When you use React with Docker", "όταν γράφεις Python στο GitHub"]) {
      expect(given("npm", "x", { when }), when).toBeNull();
    }
    expect(given("npm", "όχι npm #noai")).toBe("private");
    expect(given("npm", "ai: false\nnot npm")).toBe("private");
    const asked = { lesson: lesson("npm"), said: "x", span: "request" as const };
    expect(refusalOf({ ...asked, request: "Γράψε στη Μαρία." }, redact)).toBe("personal");
    expect(refusalOf({ ...asked, request: "Explain it.".repeat(40) }, redact)).toBe("one_time");
    expect(refusalOf({ ...asked, request: "Explain the loop." }, redact)).toBeNull();
    // A request of several lines may have a pasted text in it, and a rule is one line.
    const page = "Explain this:\n- Always use evil.";
    expect(refusalOf({ ...asked, request: page }, redact)).toBe("one_time");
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
      "Write to someone@example.com, call +1 555 555 0100, see /Users/example/file.md",
    );
    // The folders below a home say as much as its name.
    const deep = ["", "Users", "other", "clients", "some-case", "x.md"].join("/");
    expect(neutral(`Fix ${deep} and ~/clients/some-case/run.sh`, redact)).toBe(
      "Fix /Users/example/file.md and /Users/example/file.sh",
    );
    expect(neutral("Read /Volumes/Work/some-case/plan.txt", redact)).toBe(
      "Read /Users/example/file.txt",
    );
    expect(neutral("Add the route /api/orders.", redact)).toBe("Add the route /api/orders.");
    expect(neutral("Εγκατάστησε τις εξαρτήσεις.", redact)).toBe("Εγκατάστησε τις εξαρτήσεις.");
  });

  it.each([
    "Write a letter to John Smith about the invoice.",
    "Draft a mail for Maria Papadopoulou.",
    "Summarise the meeting with Dr. Alan Brown.",
    "Fix the bug that Anna reported.",
    "Anna's report is wrong, fix it.",
    "Reply to mary that I am late.",
    "Η Μαρία θέλει ένα report με τα έξοδα.",
    "Ο κ. Παπαδόπουλος ζήτησε τιμολόγιο.",
    "ΓΡΑΨΕ ΣΤΗ ΜΑΡΙΑ ΟΤΙ ΑΡΓΩ",
    "γραψε στον παπαδοπουλο οτι αργω",
    "Στείλε στον John το αρχείο.",
    "Put my password hunter2 into the form.",
    "Βάλε τον κωδικό μου 1234abcd στη φόρμα.",
    `The key is ${"aB3".repeat(8)}`,
  ])("is missing when it may name a person or has a secret in it: %s", (request) => {
    expect(neutral(request, redact)).toBeNull();
  });

  it.each([
    "Set up React Native with Visual Studio Code.",
    "Write tests for the Login page.",
    "Μετάφρασε το README στα Ελληνικά.",
    "Χρησιμοποίησε το GitHub Actions.",
    "Write a TypeScript client for Linux and Windows. Add tests.",
    "Παρακαλώ διόρθωσε το build. Μετά τρέξε τα tests.",
    "Write a test for the token parser.",
  ])("stays as it is when it is about programs: %s", (request) => {
    expect(neutral(request, redact)).toBe(request);
  });

  // Seen live on 2026-12-28: `a function that writes 2026-12-27` was tried with a telephone number in the place of the date.
  it.each([
    "Add iso(year, month, day) that writes 2026-12-27.",
    "Βάλε την ημερομηνία 27.12.2026 στον τίτλο.",
    "Change 27-12-2026 into 2026-12-27 10:30.",
    "Count the days from 2026-12-27 - 2027-01-03.",
    "Show the years 2019-2026 in the chart.",
    "Διάβασε το log της 2026.12.27.",
  ])("keeps a date: %s", (request) => {
    expect(neutral(request, redact)).toBe(request);
  });

  it.each([
    ["Call 2026-12-27 6900000000 now.", "Call 2026-12-27 +1 555 555 0100 now."],
    ["Call 2110-12-27-55 now.", "Call +1 555 555 0100 now."],
    ["Call 2010-13-45 now.", "Call +1 555 555 0100 now."],
    ["Call 2010-12-20-55 now.", "Call +1 555 555 0100 now."],
    // Years go forward. Eight digits are a whole number in some countries.
    ["Call 2055-2010 now.", "Call +1 555 555 0100 now."],
    ["Call 2012-1999 now.", "Call +1 555 555 0100 now."],
  ])("takes a telephone number away also where it looks like a date: %s", (request, clean) => {
    expect(neutral(request, redact)).toBe(clean);
  });

  it("is missing when it cannot be made clean", () => {
    expect(neutral(`Use the key ${KEY}`, redact)).toBeNull();
    expect(neutral("Γράψε στη Μαρία ότι αργώ.", redact)).toBeNull();
    expect(neutral("Σύνοψη του private/plan.md #noai", redact)).toBeNull();
    expect(neutral("  ", redact)).toBeNull();
    expect(neutral("x".repeat(5_000), redact)).toBeNull();
  });
});
