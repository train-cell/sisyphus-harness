/** The parts of a conversation as lines: at every width, in Greek and with wide signs, and with a word or a sign for each state (plan §14, H15). */
import { describe, expect, it } from "vitest";
import { cells } from "../../src/show/look.ts";
import { blockLines } from "../../src/tui/blocks.ts";
import type { FileChange } from "../../src/tui/changes.ts";
import { plainOf, themeOf } from "../../src/tui/theme.ts";
import type { Block } from "../../src/tui/view.ts";
import { receipt } from "./support/events.ts";

const at = { id: 1, rev: 0 };
const LONG = "φάκελος/με/πολύ/μακρύ/όνομα/που/δεν/έχει/κενό/για/να/σπάσει/εδώ/αρχείο.txt";
const change = (more: Partial<FileChange> = {}): FileChange => ({
  path: "a.txt",
  how: "changed",
  added: 1,
  removed: 1,
  lines: [
    { sign: " ", old: 1, now: 1, text: "ένα" },
    { sign: "-", old: 2, now: null, text: "δύο\u202e κρυφό" },
    { sign: "+", old: null, now: 2, text: `\t漢字 ${LONG} ${LONG}` },
    { sign: "~", old: null, now: null, text: "" },
  ],
  why: null,
  ...more,
});
const files = [
  change(),
  change({ path: LONG, how: "new", removed: 0 }),
  change({ path: ".env", lines: [], added: 0, removed: 0, why: "it may hold keys" }),
];
const call = (more: object): Block =>
  ({
    ...at,
    kind: "call",
    tool: "bash",
    summary: `bash: echo ${LONG}\nκαι μετά`,
    isInside: false,
    at: 0,
    state: "running",
    code: null,
    ms: null,
    ...more,
  }) as Block;

const BLOCKS: readonly Block[] = [
  { ...at, kind: "person", how: "goal", text: `Διόρθωσε το ${LONG}\nκαι πες μου 漢字漢字漢字` },
  { ...at, kind: "person", how: "steer", text: "όχι έτσι" },
  call({}),
  call({ state: "done", ms: 1234 }),
  call({ state: "failed", code: "ERR_DENIED", ms: 5, isInside: true }),
  call({ state: "unknown", ms: null }),
  { ...at, kind: "note", tone: "warn", text: `κάτι λείπει: ${LONG}` },
  { ...at, kind: "note", tone: "bad", text: "χάθηκε" },
  { ...at, kind: "check", name: "tests", outcome: "failed", detail: LONG, isRequired: true },
  { ...at, kind: "changes", files, runId: "run-1" },
  { ...at, kind: "receipt", receipt: receipt() },
];
// biome-ignore lint/suspicious/noControlCharactersInRegex: these are the signs that must not come through
const OBEYED = /[\u0000-\u001f\u007f-\u009f\u202e]/u;
const draw = (block: Block, width = 80, open: (path: string) => boolean = () => false) =>
  blockLines(block, themeOf({ width, colors: "none" }), open);

describe("the lines of a block", () => {
  it.each([20, 40, 60, 80, 120])("fit into %i columns", (width) => {
    for (const block of BLOCKS)
      for (const line of draw(block, width, () => true)) {
        expect(cells(line), line).toBeLessThanOrEqual(width);
        expect(line).not.toMatch(OBEYED);
      }
  });

  it("call a run done or undone as its receipt has it", () => {
    const first = (more: Parameters<typeof receipt>[0]) =>
      draw({ ...at, kind: "receipt", receipt: receipt(more) })[0];
    expect(first({})).toBe("✓ succeeded");
    expect(first({ state_reason: "answer_missing" })).toBe("? not done: a question had no answer");
    expect(first({ terminal_state: "failed", state_reason: "check_failed" })).toBe(
      "✗ failed: check failed",
    );
  });

  it("say the same without colors", () => {
    for (const block of BLOCKS) {
      const colored = blockLines(block, themeOf({ width: 60, colors: "full" }), () => true);
      expect(colored.map(plainOf)).toEqual(draw(block, 60, () => true));
    }
  });

  it("have the words of the person whole", () => {
    const [goal, steer] = BLOCKS;
    if (goal === undefined || steer === undefined) throw new Error("no blocks");
    expect(draw(goal, 40).join("").replace(/\s/g, "")).toContain(LONG);
    expect(draw(goal)[0]).toMatch(/^❯ Διόρθωσε/);
    expect(draw(steer).join(" ")).toContain("while it worked");
  });

  it("say of a call whether it runs, is done or has failed, and how long it took", () => {
    const [running, done, failed, unknown] = BLOCKS.slice(2, 6).map((block) => draw(block, 200)[0]);
    expect(running).toMatch(/^… bash: echo/);
    expect(done).toMatch(/^✓ bash: echo .* · 1\.2 s$/);
    expect(failed).toMatch(/^ {2}✗ bash: echo .* · ERR_DENIED$/);
    expect(unknown).toMatch(/^\? bash: echo .* · not known how it ended$/);
  });
});

describe("the changed files", () => {
  const block = BLOCKS.find(({ kind }) => kind === "changes") as Block;

  it("are a list with numbers as long as nobody opens them", () => {
    const lines = draw(block, 120);
    expect(lines[0]).toBe("± 3 files, +2 −1");
    expect(lines).toHaveLength(4);
    expect(lines[1]).toBe("  ▸ a.txt  changed +1 −1");
    expect(lines[3]).toContain("it may hold keys");
  });

  it("show their lines with numbers and signs when they are open", () => {
    const lines = draw(block, 80, (path) => path === "a.txt");
    expect(lines[1]).toBe("  ▾ a.txt  changed +1 −1");
    expect(lines[2]).toBe("    1   ένα");
    expect(lines[3]).toBe("    2 - δύο‹U+202E› κρυφό");
    expect(lines[4]).toMatch(/^ {4}2 \+ {3}漢字/);
    // A long line goes on below itself and is not cut.
    expect(lines.join("").replace(/\s/g, "")).toContain(`${LONG}${LONG}`);
    expect(lines.some((line) => line.trim() === "⋯")).toBe(true);
  });
});
