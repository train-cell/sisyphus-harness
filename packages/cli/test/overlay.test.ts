/**
 * The words of the commands about the overlay. The commands themselves are tried in `python/tests/harness_evolve/overlay`, on a copy of the
 * program that a test may change: they work in the checkout out of which they run, and here that would be the one of this project.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { Refused } from "../src/errors.ts";
import { Output } from "../src/output.ts";
import { OVERLAY } from "../src/overlay/commands.ts";
import { OverlayRefused } from "../src/overlay/engine.ts";
import { exportWords } from "../src/overlay/export-words.ts";
import { needsCheckout } from "../src/overlay/say.ts";
import { overlayWords } from "../src/overlay/words.ts";
import { cells } from "../src/show/look.ts";

const FOLDER = join(import.meta.dirname, "../../../python/harness_evolve/overlay");
const EL = overlayWords("el");
const [EN_OUT, EL_OUT] = [exportWords("en"), exportWords("el")];
const refusals = readFileSync(join(FOLDER, "refusals.py"), "utf8");
const [ofRefusals = "", ofNotes = ""] = refusals.split("NOTES: Final");
/** Each code with the number of names that its English sentence has. */
const codesIn = (text: string) =>
  [...text.matchAll(/^ {4}"(\w+)":((?:.|\n(?! {4}"\w+":|\}))*)/gm)].map(
    ([, code = "", said = ""]) => ({
      code,
      names: Math.max(0, ...[...said.matchAll(/\{(\d)\}+/g)].map(([, at]) => Number(at) + 1)),
      hasAll: said.includes("{all}"),
    }),
  );

/** What `--json` writes when a command fails. */
function failureOf(error: Error): unknown {
  const said: string[] = [];
  const [out, err] = [said, []].map(
    (into: string[]) =>
      new Writable({
        write(piece, _, done) {
          into.push(String(piece));
          done();
        },
      }),
  ) as [Writable, Writable];
  new Output("json", out, err, "/home/example").failure(error, 1);
  return JSON.parse(said.join(""));
}

/** What a person reads on the screen when a command fails: the note on stderr, line by line. */
function noteOf(error: Error): string[] {
  const said: string[] = [];
  const out = new Writable({
    write(_, __, done) {
      done();
    },
  });
  const err = new Writable({
    write(piece, _, done) {
      said.push(String(piece));
      done();
    },
  });
  new Output("human", out, err, "/home/example").failure(error, 1);
  return said
    .join("")
    .split("\n")
    .filter((line) => line !== "");
}

describe("what a failure says on the screen", () => {
  it("puts the code on a line of its own when words in lines would get wider than 80 columns by it", () => {
    const full = `${"word ".repeat(15).trim()}`;
    const lines = noteOf(new Refused("ERR_BUSY", `Two lines.\n${full}`));
    expect(lines).toEqual(["Two lines.", full, "(ERR_BUSY)"]);
    for (const line of lines) expect(cells(line)).toBeLessThanOrEqual(80);
    expect(noteOf(new Refused("ERR_BUSY", "Two lines.\nThe last."))).toEqual([
      "Two lines.",
      "The last. (ERR_BUSY)",
    ]);
  });

  it("never breaks a sentence, because a command in it is there to be copied", () => {
    const words = `Take another name: ${"models add openai-responses MODEL --address https://api.example.org/v1 --form responses"}`;
    expect(noteOf(new Refused("ERR_USAGE", words))).toEqual([`${words} (ERR_USAGE)`]);
  });
});

describe("a refusal for a program", () => {
  it("has every place that was found, and the commands that go on", () => {
    const one = { path: "a.md", line: 2, rule: "owner-data", kind: "your login name", how: [] };
    const found = [{ ...one, allowed: null, fits: "a.md", commit: "1a2b3c4d5e" }];
    const more = { found, anew: { commits: ["1a2b3c4d5e"], commands: ["git rebase"] } };
    const refused = new OverlayRefused("ERR_PRIVATE_FOUND", "1 place", ["1"], more);
    const error = { code: "ERR_PRIVATE_FOUND", message: "1 place", exit_code: 1 };
    expect(failureOf(refused)).toEqual({ error: { ...error, more } });
    expect(failureOf(new Refused("ERR_BUSY", "no"))).toEqual({
      error: { code: "ERR_BUSY", message: "no", exit_code: 1 },
    });
    // Failures are pasted into reports, so the home folder of the person is in none of them.
    const conflict = new OverlayRefused("ERR_X", "no", [], { report: "/home/example/x/C.md" });
    expect(failureOf(conflict)).toMatchObject({ error: { more: { report: "~/x/C.md" } } });
  });
});

describe("the commands that make a commit anew", () => {
  it("are explained with the commits that they are for", () => {
    for (const words of [EN_OUT, EL_OUT])
      expect(words.anew("1a2b3c4d5e, 6f7a8b9c0d")).toMatch(/edit.*pick.*1a2b3c4d5e, 6f7a8b9c0d/);
  });
});

describe("the overlay in both languages", () => {
  it.each([
    ["refusal", codesIn(ofRefusals), EL.refused, 25],
    ["note", codesIn(ofNotes), EL.notes, 6],
  ] as const)("has a Greek sentence for each %s of the engine", (_, codes, sentences, least) => {
    expect(codes.length).toBeGreaterThanOrEqual(least);
    expect(Object.keys(sentences).sort()).toEqual(codes.map(({ code }) => code).sort());
    for (const { code, names, hasAll } of codes) {
      const about = ["πρώτο", "δεύτερο", "τρίτο"].slice(0, hasAll ? 3 : names);
      const said = sentences[code]?.(about) ?? "";
      expect(said, code).toMatch(/[α-ω]{3}/);
      expect(said, code).not.toContain("undefined");
      // What only a program can read may stay out of the sentence: a state, or the name of an error in Python.
      const [first] = about;
      if (first !== undefined) expect(said, code).toContain(first);
    }
  });

  it("uses no code that has no sentence", () => {
    const known = new Set([...codesIn(ofRefusals), ...codesIn(ofNotes)].map(({ code }) => code));
    const used = readdirSync(FOLDER, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".py"))
      .flatMap((name) => [
        ...readFileSync(join(FOLDER, name), "utf8").matchAll(
          /(?:Refused\(|super\(\).__init__\(|notes\.add\()\s*"(\w+)"/g,
        ),
      ])
      .map(([, code = ""]) => code);
    expect(new Set(used).size).toBeGreaterThan(36);
    expect(used.filter((code) => !known.has(code))).toEqual([]);
  });

  it("names many files without filling the screen", () => {
    const names = Array.from({ length: 12 }, (_, at) => `f${at}.ts`);
    expect(EL.refused.ERR_HUMAN_DRIFT_OPEN?.(names)).toMatch(/f9\.ts και άλλα 2$/);
    expect(overlayWords("en").edits(names)).toMatch(/^12 files .* f9\.ts and 2 more$/);
  });

  it("needs a checkout, and says so where there is none, before anything else is done", () => {
    const installed = mkdtempSync(join(tmpdir(), "installed-"));
    try {
      for (const words of [overlayWords("en"), EL]) {
        expect(() => needsCheckout(words)).not.toThrow();
        const refused = () => needsCheckout(words, installed);
        expect(refused).toThrow(expect.objectContaining({ code: "ERR_UNAVAILABLE" }));
        expect(refused).toThrow(/git checkout.*docs\/guides\/INSTALL\.md/);
        // A worktree has a file with this name.
        writeFileSync(join(installed, ".git"), "gitdir: /somewhere/else\n");
        expect(refused).not.toThrow();
        rmSync(join(installed, ".git"));
      }
      expect(EL.noCheckout).toMatch(/[α-ω]{3}/);
    } finally {
      rmSync(installed, { recursive: true, force: true });
    }
  });

  it("says in the help of each command that it asks, and how it is told not to", () => {
    const acts = OVERLAY.filter(({ name }) => name !== "overlay");
    const names = ["begin", "take", "drop", "update", "back", "export"].map(
      (one) => `overlay ${one}`,
    );
    expect(acts.map(({ name }) => name)).toEqual(names);
    // The export changes nothing here. It asks for a name, and no word stands in for that.
    for (const { help, options } of acts.filter(({ name }) => name !== "overlay export")) {
      expect(options).toHaveProperty("yes");
      expect(help).toContain("--yes");
    }
  });

  it("names in both languages everything that the scan of an export can find", () => {
    const [parts, look, forms, person] = ["parts", "look", "forms", "person"].map((name) =>
      readFileSync(join(FOLDER, `export/${name}.py`), "utf8"),
    ) as [string, string, string, string];
    const scripts = join(FOLDER, "../../../scripts");
    const [scan, owner] = ["scan_private.py", "harness_dev/owner_words.py"].map((name) =>
      readFileSync(join(scripts, name), "utf8"),
    ) as [string, string];
    const all = (text: string, pattern: RegExp) =>
      [...text.matchAll(pattern)].map(([, one = ""]) => one);
    const closed = [
      ...all(parts, /^ {4}b"[^"]*": "([^"]+)",$/gm).map((one) => `it is ${one}`),
      ...all(parts, /(?:_Closed\(|closed=)f?"((?!it is \{kind\})[^"]+)"/g),
      ...all(parts, /^ {8}kind = "([^"]+)"$/gm).map((one) => `it is ${one}`),
    ].map((one) => one.replace("{_MOST_ENTRIES}", "2000").replace(/\{type.*\}/, "ValueError"));
    expect(closed.length).toBeGreaterThanOrEqual(18);
    const [, block = ""] = /MAIL, DOMAIN, COMPUTER[^=]*= \(([^)]*)\)/.exec(person) ?? [];
    const people = [
      ...all(block, /"([^"]+)"/g),
      ...all(owner, /(?:FULL_NAME = |add\([^\n]*, )"([^"]+)"/g),
    ].map((one) => (one === "word of your list" ? `a ${one}` : `your ${one}`));
    expect(new Set(people).size).toBe(9);
    const others = [
      ...all(look, /"(a file that stays[^"]*|the link leads[^"]*|where the picture[^"]*)"/g),
      ...all(look, /UNREADABLE, "([^"]+)"/g),
      ...all(look, /STORED, "([^"]+)"/g),
      ...all(scan, /yield (?:rule|"(?!owner)[\w-]+"), "([^"]+)"/g),
    ];
    expect(new Set(others).size).toBeGreaterThanOrEqual(8);
    for (const kind of [...closed, ...people, ...others]) {
      expect(EL_OUT.kind(kind), kind).toMatch(/[α-ω]{3}/);
      expect(EL_OUT.kind(kind), kind).not.toMatch(/\b(?:it|your|the|a|an)\b/);
      expect(EN_OUT.kind(kind)).toBe(kind);
    }
    expect(EL_OUT.kind("in the name of the file: your login name")).toMatch(
      /^στο όνομα του αρχείου: το/,
    );
    expect(EL_OUT.kind("in the link: your login name")).toMatch(/^στον σύνδεσμο: το/);
    expect(EL_OUT.kind("from before your changes: your login name")).toMatch(
      /^από πριν από τις αλλαγές σου: το/,
    );
    expect(EL_OUT.kind("in the message of the commit 1a2b3c4d5e: your full name")).toMatch(
      /^στο μήνυμα του commit 1a2b3c4d5e: το/,
    );
    // One that is new in the engine is still said, as the engine says it.
    expect(EL_OUT.kind("something new")).toBe("something new");

    const [, ways = ""] = /^PERCENT, ([\s\S]*?)\n\n/m.exec(forms) ?? [];
    const names = all(ways, /"([\w-]+)"/g);
    expect(names.length).toBe(14);
    for (const name of names) {
      expect(EL_OUT.ways[name], name).toMatch(/^[α-ωό]{2}/);
      expect(EN_OUT.ways[name], name).toBeDefined();
    }
  });
});
