/** The language of the comments in the code: a real model wrote them in English, was told so in Greek, and nothing was learned (seen live on 2026-12-28). */
import { describe, expect, it } from "vitest";
import { commentsIn } from "../../src/learning/comments.ts";
import type { Round } from "../../src/learning/history.ts";
import { holds } from "../../src/learning/judge.ts";
import type { Language, Lesson } from "../../src/learning/lesson.ts";
import { read } from "../../src/learning/reading.ts";
import { recognize } from "../../src/learning/recognize.ts";
import { claimOf, claimOfText, relationOf, ruleOf } from "../../src/learning/rule.ts";

const wrote = (target: string, text: string, said = "Πρόσθεσε τη συνάρτηση iso."): Round => ({
  ...{
    run_id: "run-1",
    said,
    source: { session: "session-1", turn: 0, entry: null },
    answer: "Έτοιμο.",
    undone: [],
  },
  acts: [{ kind: "write", tool: "edit", target, text, ok: true, turn: 1 }],
  ...{ failures: 0, checked: true, ended: "succeeded" },
});
const ENGLISH = [
  "def iso(year: int, month: int, day: int) -> str:",
  '    """2026-12-27 for the 27th of December."""',
  "    # The order in which computers sort dates.",
  '    return f"{year:04}-{month:02}-{day:02}"',
].join("\n");
const GREEK = ENGLISH.replace("for the 27th of December", "για την 27η Δεκεμβρίου").replace(
  "The order in which computers sort dates",
  "Η σειρά με την οποία ταξινομούν οι υπολογιστές",
);
const wishOf = (said: string) =>
  read(said).wishes.flatMap((wish) => (wish.kind === "comments" ? [wish.language] : []));

describe("a wish about the comments", () => {
  it.each<[string, Language]>([
    [
      "Όχι, τα σχόλια και τα docstrings σε αυτό το έργο τα γράφουμε πάντα στα ελληνικά. Διόρθωσέ το.",
      "el",
    ],
    ["Τα σχόλια να είναι στα ελληνικά.", "el"],
    ["Γράφε πάντα τα σχόλια του κώδικα στα ελληνικά.", "el"],
    ["Θέλω τα σχόλια στα αγγλικά, όχι στα ελληνικά.", "en"],
    ["Στο εξής ελληνικά σχόλια.", "el"],
    ["No, comments in this project are always in Greek.", "el"],
    ["Write the comments in English, please.", "en"],
    ["Comments and docstrings must be in English, not Greek.", "en"],
    ["Always use Greek comments.", "el"],
    ["Σου είπα: σχόλια μόνο στα ελληνικά!", "el"],
    ["Από εδώ και πέρα τα σχόλια του κώδικα στα ελληνικά.", "el"],
    ["Προτιμώ αγγλικά σχόλια", "en"],
    ["Γράψε μου τα σχόλια στα ελληνικά, διόρθωσέ τα.", "el"],
    ["Ωραία, αλλά τα σχόλια τα θέλω στα ελληνικά.", "el"],
    ["Στο project αυτό τα σχόλια είναι στα ελληνικά.", "el"],
    ["Write the comments in Greek and run the tests again.", "el"],
    ["The comments must be Greek, not English", "el"],
    ["Use English for all comments", "en"],
    ["Can you write the comments in Greek?", "el"],
    ["Please keep code comments in English.", "en"],
    ["Comments in English only.", "en"],
  ])("is heard in «%s»", (said, language) => {
    expect(wishOf(said)).toEqual([language]);
  });

  it.each([
    "Βάλε ένα σχόλιο στα ελληνικά που λέει γιατί.",
    "Add a comment in English that says why.",
    "Μη γράφεις τα σχόλια στα αγγλικά.",
    "Never write comments in English.",
    "Τα σχόλια του a.py να είναι στα ελληνικά.",
    "Τα σχόλια στο src/a.py να είναι στα ελληνικά.",
    "Πρόσθεσε σχόλια στα ελληνικά.",
    "Add comments in English.",
    "The comments of our users are always in Greek.",
    "The comments explain Greek dates.",
    "Διάβασε τα σχόλια.",
    "Απάντησε στα ελληνικά.",
    "Σβήσε τα σχόλια και απάντησε στα ελληνικά.",
    "Translate the comments of the users into Greek.",
  ])("is not heard in «%s»", (said) => {
    expect(wishOf(said)).toEqual([]);
  });

  // Each of them tells something, asks for other work or speaks of the comments of a page. Whatever was written before it, it is no rule.
  it.each([
    "Η σελίδα δείχνει τα σχόλια στα ελληνικά όταν η γλώσσα είναι el.",
    "Διάβασα τα σχόλια, είναι στα αγγλικά και είναι μια χαρά.",
    "Τα μηνύματα λάθους στα ελληνικά, τα σχόλια άστα όπως είναι.",
    "Τα σχόλιά μου είναι στα ελληνικά.",
    "Τα σχόλια στο blog είναι στα ελληνικά.",
    "Τα σχόλια είναι στα ελληνικά όταν ο χρήστης είναι από εδώ.",
    "Show the comments in Greek when the user's locale is el.",
    "The comments in English were great, thank you!",
    "Delete the comments and write the docs in English.",
    "The parser breaks on comments in Greek, fix it.",
    "The comments in this file should be in Greek.",
    "Comments in Greek, that is how our users write them.",
    "The comments are in Greek and use UTF-8.",
    "Some comments are in English.",
    "This Greek project must have comments.",
    "Why are the comments in English? In Greek, please.",
    "Τα σχόλια δεν μου αρέσουν. Στα ελληνικά!",
  ])("becomes no rule out of «%s»", (said) => {
    for (const written of [ENGLISH, GREEK]) {
      const before = [{ ...wrote("dates.py", written), answer: "It is done." }];
      const found = recognize({ said, before, undone: [] });
      expect([found.verdict, found.lesson]).not.toEqual(["correction", expect.anything()]);
    }
  });
});

describe("a question about the comments", () => {
  it.each(["Why are the comments in English?", "Γιατί είναι τα σχόλια στα αγγλικά;"])(
    "is heard as one, and teaches nothing: «%s»",
    (said) => {
      const found = recognize({ said, before: [wrote("dates.py", ENGLISH)], undone: [] });
      expect([found.verdict, found.reason, found.signals]).toEqual([
        "unclear",
        "only_a_question",
        expect.arrayContaining(["why"]),
      ]);
    },
  );
});

describe("the comments of a text", () => {
  it.each<[string, string, string[]]>([
    [
      "a.py",
      ENGLISH,
      ["2026-12-27 for the 27th of December.", "The order in which computers sort dates."],
    ],
    ["b.py", 'x = """no word for people"""\n', []],
    ["a.sh", "#!/bin/sh\necho '# not one' # the end\n", ["the end"]],
    [
      "a.ts",
      'const at = "http://x.example"; // where it is\n/**\n * What it\n * does.\n */',
      ["where it is", "What it does."],
    ],
    ["a.css", "/* the head */ a { color: #fff }", ["the head"]],
    ["a.sql", "select 1 -- one row\n", ["one row"]],
    ["a.html", "<!-- the menu --><b>text</b>", ["the menu"]],
    ["README.md", "# A title\n", []],
    ["a.unknown", "# what is this", []],
    ["Makefile", "all: # everything\n", ["everything"]],
    ["c.py", 'def f():\n    r"""What it does."""\n    return 1\n', ["What it does."]],
    ["d.py", 'db.execute(\n    """\n    select name from users\n    """\n)\n', []],
    ["e.py", 'HELP = [\n    "a",\n    """shows all the files""",\n]\n', []],
    ["f.py", 'class A:  # one\n\n    """What it is."""\n', ["one", "What it is."]],
    ["b.ts", "const isGlob = /[/*]/.test(path);\nstart(all, files);\n// the end\n", ["the end"]],
    ["c.ts", "const isGlob = /[^a/*]/.test(path);\nstart();\n", []],
    ["a.tsx", "return <p>{/* the menu */}</p>;\n", ["the menu"]],
    ["d.ts", "f(/* the name */ a);\n", ["the name"]],
  ])("of %s are found", (path, text, found) => {
    expect(commentsIn(path, text)).toEqual(found);
  });

  it("are looked at in no time, also in a text that never closes one", () => {
    const began = performance.now();
    commentsIn("a.ts", "/*".repeat(200_000));
    commentsIn("a.py", '"""'.repeat(100_001));
    commentsIn("a.py", `${"'".repeat(200_000)}#`);
    commentsIn("a.py", `'${"\\'".repeat(200_000)}`);
    expect(performance.now() - began).toBeLessThan(1_000);
  });
});

describe("whether the work keeps to it", () => {
  const inGreek = { kind: "comments_in", language: "el" } as const;
  it.each<[string, Round, boolean]>([
    ["comments in the other language", wrote("dates.py", ENGLISH), false],
    ["comments in this one", wrote("dates.py", GREEK), true],
    [
      "one of two in the other",
      wrote("dates.py", GREEK.replace(/Η σειρά.*/, "The order of the computers here.")),
      false,
    ],
    ["no comments", wrote("dates.py", "x = 1\n"), true],
    ["a text for people", wrote("notes.md", "Everything here is English."), true],
    [
      "a mark for a tool",
      wrote(
        "a.py",
        "import a  # noqa: F401 because the other module needs it\nx = 1  # type: ignore[attr-defined]\n",
      ),
      true,
    ],
    ["a few names", wrote("a.ts", "// see useState\n"), true],
  ])("%s", (_, done, keeps) => {
    expect(holds(inGreek, done)).toBe(keeps);
  });
});

describe("a comment that was there before", () => {
  const inGreek = { kind: "comments_in", language: "el" } as const;
  const act = (old: string, text: string): Round => {
    const round = wrote("a.ts", text);
    return { ...round, acts: round.acts.map((one) => ({ ...one, old })) };
  };
  it("is not the work of this round, and a new one in the same block is", () => {
    const old = "/**\n * What the old part does here.\n */\nold();";
    expect(holds(inGreek, act(old, `${old}\nfresh();`))).toBe(true);
    expect(holds(inGreek, act(old, `${old}\n// What the new part does here.\nfresh();`))).toBe(
      false,
    );
    const changed = old.replace("does here.", "does here, and why it is so.");
    expect(holds(inGreek, act(old, changed))).toBe(false);
  });
});

describe("a rule about the answers and the comments at once", () => {
  const both = (answers: string, comments: string) =>
    claimOfText(`Answer in ${answers}. Write the comments in ${comments}.`);
  it.each<[string, string, string]>([
    ["Greek", "Greek", "same"],
    ["Greek", "English", "opposite"],
    ["English", "Greek", "opposite"],
  ])("against answers in %s and comments in %s is %s", (answers, comments, relation) => {
    expect(relationOf(both("Greek", "Greek"), both(answers, comments))).toBe(relation);
    expect(relationOf(both(answers, comments), both("Greek", "Greek"))).toBe(relation);
  });
});

describe("the correction of the live run", () => {
  const said =
    "Όχι, τα σχόλια και τα docstrings σε αυτό το έργο τα γράφουμε πάντα στα ελληνικά. Διόρθωσέ το.";

  it("is one, for always, and becomes a rule that says the same when it is read again", () => {
    const found = recognize({ said, before: [wrote("dates.py", ENGLISH)], undone: [] });
    expect(found).toMatchObject({
      ...{ verdict: "correction", reason: "goes_against_what_was_done", span: "always" },
      lesson: { language: "el", when: null, expects: [{ kind: "comments_in", language: "el" }] },
    });
    const rule = ruleOf(found.lesson as Lesson, null);
    expect(rule).toBe("Γράφε τα σχόλια του κώδικα στα ελληνικά.");
    expect(relationOf(claimOf(found.lesson as Lesson), claimOfText(rule))).toBe("same");
    const other = claimOfText("Write the comments in the code in English.");
    expect(relationOf(claimOf(found.lesson as Lesson), other)).toBe("opposite");
    // An answer in Greek is another matter.
    const answers = claimOfText("Απάντα στα αγγλικά.");
    expect(relationOf(claimOf(found.lesson as Lesson), answers)).toBe("none");
  });

  it("is none where the comments are right already, and none where the person had asked for the others", () => {
    const right = recognize({ said, before: [wrote("dates.py", GREEK)], undone: [] });
    expect([right.verdict, right.reason]).toEqual(["unclear", "nothing_done_goes_against_it"]);
    const asked = wrote("dates.py", ENGLISH, "Πρόσθεσε την iso. Γράψε τα σχόλια στα αγγλικά.");
    const changed = recognize({ said, before: [asked], undone: [] });
    expect([changed.verdict, changed.reason]).toEqual(["unclear", "asked_for_it_before"]);
  });
});
