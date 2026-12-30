/** A question to a person stands whole and last (plan H12): what is told while it waits goes above it, and nothing is written into its line. */
import { PassThrough, Writable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import type { Io } from "../src/io.ts";
import { Output } from "../src/output.ts";
import { EventLines } from "../src/show/events.ts";
import { lookOf } from "../src/show/look.ts";
import { sittingIn } from "../src/work/attend.ts";
import { Workshop, writes } from "./support/workshop.ts";
import { Emulator } from "./tui/support/emulator.ts";
import { told } from "./tui/support/events.ts";
import { Terminal } from "./tui/support/pty.ts";

/** Standard output and standard error of a program at one terminal. The system makes a line feed a new line, as at a real one. */
class Glass extends Writable {
  readonly isTTY = true;
  readonly columns: number;
  raw = "";
  readonly #screen: Emulator;

  constructor(screen: Emulator) {
    super({ decodeStrings: false });
    this.#screen = screen;
    this.columns = screen.columns;
  }

  override _write(piece: string | Buffer, _encoding: string, done: () => void): void {
    this.raw += piece.toString();
    this.#screen.write(piece.toString().replaceAll("\n", "\r\n"));
    done();
  }
}

const TITLE = { en: "Allow this once?", el: "Να επιτραπεί αυτό μία φορά, για το «πρόγραμμα»;" };
const ROWS = [["what", "write: q0.txt"]] as const;

function desk(columns: number, env: Record<string, string> = {}) {
  const screen = new Emulator(columns, 40);
  const [stdout, stderr] = [new Glass(screen), new Glass(screen)];
  const stdin = Object.assign(new PassThrough(), { isTTY: true });
  const io: Io = {
    ...{ stdin, stdout, stderr, cwd: "/" },
    env: { NO_COLOR: "1", ...env },
    interrupted: new AbortController().signal,
  };
  const look = lookOf(io, true);
  const output = new Output("human", stdout, stderr);
  const lines = new EventLines(output, look, false);
  const sitting = sittingIn({ io, output, look }, lines);
  if (sitting?.decide === undefined) throw new Error("nobody sits here");
  const { decide } = sitting;
  const events = told();
  const rows = () => screen.lines.map((line) => line.trimEnd()).filter((line) => line !== "");
  /** The lines of the screen as one text: what the terminal has broken is whole again. */
  const inOne = () => rows().join("").replace(/\s+/g, " ");
  const until = async (words: string) => {
    for (const end = Date.now() + 10_000; !inOne().includes(words.replace(/\s+/g, " ")); ) {
      if (Date.now() > end) throw new Error(`never came: ${words}\n${rows().join("\n")}`);
      await pause(5);
    }
  };
  return {
    ...{ screen, stderr, output, rows, inOne, until },
    tells: (type: string, payload: Parameters<typeof events>[1]) =>
      lines.show(events(type as Parameters<typeof events>[0], payload)),
    asks: (title: string, signal = new AbortController().signal) =>
      decide({ title, rows: ROWS }, signal),
    types: (keys: string) => void stdin.write(keys),
  };
}

const NEEDED = { summary: 'Change in "proj" with write: "q0.txt" and more words than fit here' };
const HEAD = "? an approval is needed: ";

describe.each([
  [40, "en"],
  [60, "en"],
  [100, "en"],
  [40, "el"],
  [60, "el"],
] as const)("a question at %i columns, %s", (columns, language) => {
  const title = TITLE[language];
  const question = `${title} [y/N]`;
  /** Of a question that has two rows here the first one could be left over, so its beginning is counted. */
  const begins = title.slice(0, 15);

  it("stands whole and last, whether the line of the event comes before it or while it waits", async () => {
    const before = desk(columns);
    before.tells("approval_needed", NEEDED);
    const first = before.asks(title);
    await before.until(question);

    const meanwhile = desk(columns);
    const second = meanwhile.asks(title);
    await meanwhile.until(question);
    meanwhile.tells("approval_needed", NEEDED);

    for (const at of [before, meanwhile]) {
      expect(at.inOne().split(HEAD)).toHaveLength(2);
      expect(at.inOne().split(begins)).toHaveLength(2);
      expect(at.inOne().endsWith(question)).toBe(true);
      expect(at.rows().filter((row) => row.startsWith(HEAD))).toHaveLength(1);
      // What is typed stands behind the question.
      expect(at.screen.lines[at.screen.cursor.row]?.trimEnd().endsWith("[y/N]")).toBe(true);
      at.types("y\n");
    }
    expect(await Promise.all([first, second])).toEqual([true, true]);
  });

  it("keeps what was typed so far, however much is told meanwhile", async () => {
    const at = desk(columns);
    const answer = at.asks(title);
    await at.until(question);
    at.types("ye");
    await at.until(`${question} ye`);
    for (const name of ["one", "two", "three"]) at.tells("tool_start", { summary: `read ${name}` });
    at.output.note("! a note of the harness");
    expect(at.inOne().endsWith(`${question} ye`)).toBe(true);
    expect(at.inOne().split(begins)).toHaveLength(2);
    expect(at.rows()).toEqual(
      expect.arrayContaining([
        "· read one",
        "· read two",
        "· read three",
        "! a note of the harness",
      ]),
    );
    at.types("s\n");
    expect(await answer).toBe(true);
    at.tells("tool_start", { summary: "read after" });
    expect(at.rows().at(-1)).toBe("· read after");
  });

  it("is not broken by a text of the model that comes in pieces, and no word of it is lost", async () => {
    const at = desk(columns);
    const answer = at.asks(title);
    await at.until(question);
    for (const text of ["Γρά", "φω το αρ", "χείο.\nΚαι με", "τά"])
      at.tells("token_delta", { text });
    expect(at.rows()).toContain("Γράφω το αρχείο.");
    expect(at.inOne().endsWith(question)).toBe(true);
    at.types("n\n");
    expect(await answer).toBe(false);
    at.tells("token_delta", { text: " τελειώνω.\n" });
    expect(at.rows().at(-1)).toBe("Και μετά τελειώνω.");
  });
});

describe("a question that nobody answers any more", () => {
  it("keeps its line, and what is told then begins below it", async () => {
    const at = desk(60);
    const gone = new AbortController();
    const answer = at.asks(TITLE.en, gone.signal);
    await at.until("[y/N]");
    gone.abort();
    at.tells("tool_start", { summary: "read one" });
    expect(await answer).toBeNull();
    at.tells("tool_start", { summary: "read two" });
    expect(at.rows().slice(-2)).toEqual([`${TITLE.en} [y/N]`, "· read two"]);
  });
});

describe("a terminal that knows no orders", () => {
  it("gets the question once more under the line, and no sign that it cannot read", async () => {
    const at = desk(60, { TERM: "dumb" });
    const answer = at.asks(TITLE.en);
    await at.until("[y/N]");
    const { length } = at.stderr.raw;
    at.output.note("! a note");
    const since = at.stderr.raw.slice(length);
    expect(since).toBe(`\n! a note\n${TITLE.en} [y/N] `);
    at.types("y\n");
    expect(await answer).toBe(true);
  });
});

describe("the program itself at a terminal", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(closeReplays);
  afterAll(() => shop.close());

  // Which of the two comes first is left to the computer here. What a person sees is the same.
  it.each([
    [40, "en_US.UTF-8"],
    [60, "el_GR.UTF-8"],
  ])(
    "shows the event and the question each on its own, at %i columns, %s",
    async (columns, LANG) => {
      await shop.scene([writes("q0.txt", "ένα\n"), says(text("Έτοιμο."))]);
      const words = ["run", "Γράψε το q0", "-m", "ask"];
      const terminal = new Terminal(shop, { words, columns, rows: 60, env: { LANG } });
      try {
        await terminal.sees("an approval is needed: ");
        await terminal.sees("Allow this once? [y/N]");
        const rows = terminal.screen.lines.filter((row) => row !== "");
        expect(rows.at(-1)).toBe("Allow this once? [y/N]");
        expect(rows.filter((row) => row.startsWith("? an approval is needed: "))).toHaveLength(1);
        expect(rows.filter((row) => row.includes("Allow this once?"))).toHaveLength(1);
        terminal.type("y\r");
        expect((await terminal.ended).code).toBe(0);
        expect(terminal.text).toContain("Allow this once? [y/N] y");
        expect(terminal.text).toContain("Έτοιμο.");
      } finally {
        await terminal.close();
      }
    },
  );
});
