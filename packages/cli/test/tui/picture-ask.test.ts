/** The question to the terminal whether it draws pictures. The terminals here are streams that answer as the real ones do, sign by sign. */
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { askTerminal } from "../../src/tui/picture/ask.ts";

const ESC = "\u001b";
const WHO = `${ESC}[>0q`;
const CAN = `${ESC}_Gi=31`;
const KIND = `${ESC}[?62;4c`;

type Answers = (asked: string) => string;
/** What each terminal answers to the two rounds of questions. */
const KITTY: Answers = (asked) =>
  asked.includes(WHO)
    ? `${ESC}P>|kitty(0.42.1)${ESC}\\${KIND}`
    : `${ESC}_Gi=31;OK${ESC}\\${ESC}[6;34;16t${KIND}`;
const ITERM: Answers = (asked) =>
  asked.includes(WHO)
    ? `${ESC}P>|iTerm2 3.5.14${ESC}\\${KIND}`
    : `${ESC}]1337;ReportCellSize=17.0;8.0;2.0${ESC}\\${KIND}`;
const WEZTERM: Answers = (asked) =>
  asked.includes(WHO)
    ? `${ESC}P>|WezTerm 20240203${ESC}\\${KIND}`
    : `${ESC}_Gi=31;OK${ESC}\\${ESC}]1337;ReportCellSize=20.0;10.0;1.0\u0007${ESC}[6;20;10t${KIND}`;
/** It knows its version and nothing of pictures. */
const PLAIN: Answers = (asked) =>
  asked.includes(WHO) ? `${ESC}P>|foot(1.16.2)${ESC}\\${KIND}` : `${ESC}[6;18;9t${KIND}`;
/** It says only which kind it is, as the terminal of a Mac does. */
const OLD: Answers = () => KIND;
const REFUSES: Answers = (asked) =>
  asked.includes(WHO)
    ? `${ESC}P>|kitty(0.10)${ESC}\\${KIND}`
    : `${ESC}_Gi=31;ENOTSUPPORTED:no${ESC}\\${KIND}`;

function terminal(answers: Answers | null, typed = "") {
  const raw: boolean[] = [];
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    isRaw: false,
    setRawMode(is: boolean) {
      raw.push(is);
      stdin.isRaw = is;
    },
  });
  let written = "";
  const stdout = Object.assign(new PassThrough(), { isTTY: true });
  stdout.on("data", (piece: Buffer) => {
    const asked = piece.toString("latin1");
    written += asked;
    const said = answers?.(asked) ?? "";
    // The answer comes in two pieces, and between them somebody types.
    const half = Math.floor(said.length / 2);
    stdin.write(Buffer.from(said.slice(0, half), "latin1"));
    setImmediate(() => stdin.write(Buffer.from(said.slice(half), "latin1")));
  });
  if (typed !== "") stdin.write(typed);
  return { stdin, stdout, raw, written: () => written };
}
const ENV = { TERM: "xterm-256color" };

describe("the question whether a terminal draws pictures", () => {
  it.each([
    ["kitty", KITTY, { way: "kitty", cell: { widthPx: 16, heightPx: 34 } }],
    ["iTerm2", ITERM, { way: "iterm2", cell: { widthPx: 16, heightPx: 34 } }],
    ["one that knows both ways", WEZTERM, { way: "kitty", cell: { widthPx: 10, heightPx: 20 } }],
    ["one that knows none", PLAIN, null],
    ["one that refuses it", REFUSES, null],
  ])("is answered by %s", async (_name, answers, found) => {
    const at = terminal(answers);
    expect(await askTerminal({ ...at, env: ENV }, 5_000)).toEqual(found);
    // The terminal is left as it was.
    expect([at.raw, at.stdin.isRaw]).toEqual([[true, false], false]);
  });

  it("counts by the answer and not by the name: one that is called kitty and does not answer draws none", async () => {
    const env = { TERM: "xterm-kitty", TERM_PROGRAM: "ghostty", KITTY_WINDOW_ID: "1" };
    expect(await askTerminal({ ...terminal(PLAIN), env }, 5_000)).toBeNull();
    expect(await askTerminal({ ...terminal(null), env }, 30)).toBeNull();
  });

  it("is not asked further when it does not say its version: such a one could write the question on the screen", async () => {
    const at = terminal(OLD);
    expect(await askTerminal({ ...at, env: ENV }, 5_000)).toBeNull();
    expect(at.written()).toBe(`${WHO}${ESC}[c`);
    expect(at.written()).not.toContain(CAN);
  });

  it.each([
    ["tmux", { TERM: "xterm-kitty", TMUX: "/tmp/tmux-501/default,1,0" }],
    ["tmux by its kind", { TERM: "tmux-256color" }],
    ["screen", { TERM: "screen-256color", STY: "1.pts" }],
    ["zellij", { TERM: "xterm-ghostty", ZELLIJ: "0" }],
    ["one that shows only letters", { TERM: "dumb" }],
    ["nothing known", {}],
  ])("is never written inside of %s", async (_name, env) => {
    const at = terminal(KITTY);
    expect(await askTerminal({ ...at, env }, 5_000)).toBeNull();
    expect([at.written(), at.raw]).toEqual(["", []]);
  });

  it("is never written into a pipe", async () => {
    const at = terminal(KITTY);
    const pipe = new PassThrough();
    expect(await askTerminal({ ...at, stdout: pipe, env: ENV }, 5_000)).toBeNull();
    expect(pipe.read()).toBeNull();
    expect(await askTerminal({ ...at, stdin: new PassThrough(), env: ENV }, 5_000)).toBeNull();
    expect(at.written()).toBe("");
  });

  it("loses no key that is pressed meanwhile, and gives none of the answers to whoever reads next", async () => {
    const at = terminal(KITTY, "γειά ");
    await askTerminal({ ...at, env: ENV }, 5_000);
    at.stdin.end("σου");
    const read: Buffer[] = [];
    for await (const piece of at.stdin) read.push(piece as Buffer);
    expect(Buffer.concat(read).toString("utf8")).toBe("γειά σου");
  });
});
