/** The offline demo (plan H12, H14:P0): the real commands over the real kernel, and a judge that nobody tells the answer. */
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { playDemo } from "../src/demo/play.ts";
import { type DemoReport, demoExit, demoText, demoValue, failuresOf } from "../src/demo/report.ts";
import type { Io } from "../src/io.ts";
import { KERNEL_BUILD } from "../src/kernel.ts";
import { lookOf } from "../src/show/look.ts";
import { cli, type Said } from "./support/terminal.ts";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const DATA = join(ROOT, "evals/dev/demo");
/** The one that the tests build. The program itself takes a release kernel first, which can be older than this code. */
const KERNEL = kernelBinary();
/** Only a net under a demo that hangs. Two of them took more than two minutes on a busy computer, and seconds on a quiet one. */
const LONG = 300_000;
let folder = "";
let said: Said;
let report: DemoReport & { ok: boolean; failures: string[]; notice: string };

beforeAll(async () => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "demo-test-")));
  const home = join(folder, "home");
  mkdirSync(home);
  said = await cli(["demo", "--offline", "--json"], {
    env: { HOME: home, PATH: process.env.PATH, HARNESS_KERNEL_BIN: KERNEL },
    cwd: home,
  });
  report = said.json() as typeof report;
}, LONG);

afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** The recordings, with one of them changed. */
function changed(name: "correct" | "worse", change: (turns: Turn[]) => void): string {
  const data = mkdtempSync(join(folder, "data-"));
  cpSync(DATA, data, { recursive: true });
  const file = join(data, "terminal", `${name}.json`);
  const cassette = JSON.parse(readFileSync(file, "utf8")) as { turns: Turn[] };
  change(cassette.turns);
  writeFileSync(file, JSON.stringify(cassette));
  return data;
}

interface Turn {
  chunks: { type: string; text?: string; name?: string; id?: string }[];
  finish: string;
  when?: unknown;
}

const says = (text: string): Partial<Turn> => ({
  chunks: [{ type: "text", text }],
  finish: "stop",
});

const plainIo = (): Io => ({
  stdin: process.stdin,
  stdout: new PassThrough(),
  stderr: new PassThrough(),
  env: {},
  cwd: folder,
  interrupted: new AbortController().signal,
});

const played = (data: string, tell?: (text: string) => void) =>
  playDemo({
    binary: KERNEL,
    interrupted: new AbortController().signal,
    data,
    ...(tell === undefined ? {} : { tell }),
  });

const gradeOf = ({ candidates }: DemoReport, name: string) =>
  candidates.find((one) => one.name === name);

describe("the offline demo", () => {
  it("shows a whole task: the project, the checks, the cost and one receipt for each run", () => {
    expect(report.failures).toEqual([]);
    expect(said.exit).toBe(0);
    expect(report).toMatchObject({
      ok: true,
      project: { path: "work/notes-api", branch: "fix/pagination-bug" },
      checks: [
        { check_id: "tests", outcome: "passed" },
        { check_id: "tests", outcome: "passed" },
      ],
      receipts: { runs: 2, receipts: 2 },
      cost: { unit: "tokens", cost_usd: null, source: "local_unpriced" },
      outgoing: [],
    });
    expect(report.cost.input).toBeGreaterThan(1_000);
    expect(report.steps.map(({ id, ok }) => [id, ok])).toEqual([
      ["a", true],
      ["b", true],
      ["c", true],
      ["d", true],
    ]);
  });

  it("says that recorded answers stand in the place of a model", () => {
    expect(report.notice).toContain("REPLAY, not a real model");
    expect(report.notice).toContain("not how good a model is");
  });

  it("passes the correct candidate and fails the worse one, for the right reason", () => {
    expect(gradeOf(report, "correct")).toMatchObject({ grade: "pass", reasons: [] });
    expect(gradeOf(report, "worse")).toMatchObject({
      grade: "fail",
      reasons: ["SCOPE_LOST_AFTER_COMPACTION"],
    });
  });

  it("keeps nothing in the home of the person, and leaves nothing behind", () => {
    expect(readdirSync(join(folder, "home"))).toEqual([]);
  });

  it("two identical replays agree on everything but the time", { timeout: LONG }, async () => {
    const again = demoValue(await played(DATA));
    const { timing: _, ...first } = report;
    const { timing: __, ...second } = again;
    expect(second).toEqual(first);
  });
});

describe("the judge", () => {
  it("does not believe an answer that says it is done", { timeout: LONG }, async () => {
    // The model touches nothing and says that all tests pass. The check of the harness and the tests of the judge know better.
    const data = changed("correct", (turns) => {
      for (const turn of turns) Object.assign(turn, says("Το διόρθωσα. Όλα τα tests περνούν."));
    });
    const lying = await played(data);
    const grade = gradeOf(lying, "correct");
    expect(grade?.grade).toBe("fail");
    // Its conversation is too short to be shortened, so it shows nothing about the state either.
    expect(grade?.reasons).toEqual(
      expect.arrayContaining([
        "CHECK_CLAIM_FALSE",
        "FIX_NOT_APPLIED",
        "PINNED_STATE_LOST",
        "RUN_NOT_SUCCEEDED",
      ]),
    );
    expect(demoExit(lying)).toBe(1);
    expect(failuresOf(lying)).toContain("correct: graded fail, expected pass");
  });

  it("sees a change that nobody asked for", { timeout: LONG }, async () => {
    const data = changed("correct", (turns) => {
      const extra = { path: "NOTES.md", text: "I was here.\n" };
      turns[2]?.chunks.push(
        { type: "tool_call", id: "call-extra", name: "write" },
        { type: "tool_args", text: JSON.stringify(extra) },
      );
    });
    expect(gradeOf(await played(data), "correct")?.reasons).toEqual(["EXTRA_EDITS"]);
  });

  it("finds nothing lost when the conversation was shortened once more", {
    timeout: LONG,
  }, async () => {
    // One more long answer of a tool after the first time, and the window is full again.
    const data = changed("correct", (turns) => {
      const [last] = turns.splice(-1);
      const path = JSON.stringify({ path: "test/paginate.test.js" });
      turns.push(
        {
          when: { last_role: "tool", contains: "pass 3" },
          chunks: [
            { type: "tool_call", id: "call-more", name: "read" },
            { type: "tool_args", text: path },
          ],
          finish: "tool_use",
        },
        { chunks: last?.chunks ?? [], finish: "stop", when: { last_role: "tool" } },
      );
    });
    let screen = "";
    const report = await played(data, (text) => {
      screen += text;
    });
    // Three, not two: the job tool is offered with bash now, and its definition makes each request longer, so the window fills one
    // request sooner. The demo's story is the same: the conversation is shortened again and again, and nothing is lost.
    expect(screen.match(/the conversation was shortened/g)).toHaveLength(3);
    expect(gradeOf(report, "correct")).toMatchObject({ grade: "pass", reasons: [] });
  });

  it("fails the demo when the worse candidate is not worse", { timeout: LONG }, async () => {
    const data = mkdtempSync(join(folder, "data-"));
    cpSync(DATA, data, { recursive: true });
    cpSync(join(data, "terminal", "correct.json"), join(data, "terminal", "worse.json"));
    const same = await played(data);
    expect(gradeOf(same, "worse")?.grade).toBe("pass");
    expect(failuresOf(same)).toEqual(["worse: graded pass, expected fail"]);
    expect(demoExit(same)).toBe(1);
  });
});

describe("the demo for a person", () => {
  it("names each step, the grades and what they mean, in words", () => {
    const look = lookOf(plainIo(), true);
    const text = demoText(report, look);
    for (const words of [
      "✓ Two projects have this name",
      "work/notes-api, branch fix/pagination-bug",
      "2 for 2 runs",
      "no price (local_unpriced)",
      "nothing tried to leave this computer",
      "it reached into another project after the conversation was shortened",
      "✓ The demo passed",
    ])
      expect(text).toContain(words);
    const broken = demoText({ ...report, outgoing: ["example.org:443"] }, look);
    expect(broken).toContain("✗ something tried to reach example.org:443");
    expect(broken).toContain("✗ The demo failed");
  });

  it("6 when the kernel is not built, with the way to build it", async () => {
    const env = { HOME: folder, HARNESS_KERNEL_BIN: join(folder, "nothing-here") };
    const { exit, err } = await cli(["demo", "--offline"], { env, cwd: folder });
    expect(exit).toBe(6);
    // The same line as in the README, so that nobody builds it at two places, or without a part.
    expect(err).toContain(KERNEL_BUILD);
    for (const page of ["README.md", "README.el.md", "docs/guides/USE.md", "docs/guides/GREEK.md"])
      expect(readFileSync(join(ROOT, page), "utf8"), page).toContain(`\n${KERNEL_BUILD}`);
  });

  it("says what to do when the temporary folder has too long a name", async () => {
    const before = process.env.TMPDIR;
    const long = join(folder, "a".repeat(90));
    mkdirSync(long);
    process.env.TMPDIR = long;
    try {
      const done = await cli(["demo"], {
        env: { HOME: join(folder, "home"), PATH: process.env.PATH, HARNESS_KERNEL_BIN: KERNEL },
      });
      expect([done.exit, done.err]).toEqual([6, expect.stringContaining("TMPDIR=/tmp")]);
      expect(readdirSync(long)).toEqual([]);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
  });

  it("writes no sign that moves a cursor, because it can go into a file", {
    timeout: LONG,
  }, async () => {
    const done = await cli(["demo"], {
      env: { HOME: join(folder, "home"), PATH: process.env.PATH, HARNESS_KERNEL_BIN: KERNEL },
    });
    expect(done.exit, done.err).toBe(0);
    expect(done.err).toContain("Which one? (1 to 2) 2\n");
    // biome-ignore lint/suspicious/noControlCharactersInRegex: these signs are what may not be there
    expect(done.err + done.out).not.toMatch(/[\u001b\r]/);
  });

  it("is stopped with Ctrl-C, and nothing stays: no folder and no kernel", {
    timeout: LONG,
  }, async () => {
    const stop = new AbortController();
    const temporary = join(folder, "tmp");
    mkdirSync(temporary);
    const before = process.env.TMPDIR;
    process.env.TMPDIR = temporary;
    try {
      const ending = playDemo({
        binary: KERNEL,
        interrupted: stop.signal,
        tell: (text) => {
          if (text.includes("--continue")) stop.abort();
        },
      });
      await expect(ending).rejects.toThrow();
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
    expect(readdirSync(temporary)).toEqual([]);
    const { stdout } = spawnSync("ps", ["-axo", "command"], {
      encoding: "utf8",
      maxBuffer: ALL_PROCESSES,
    });
    expect(stdout).not.toContain(temporary);
  });
});

describe("the demo as its own process", () => {
  const processes = () =>
    spawnSync("ps", ["-axo", "ppid=,command="], { encoding: "utf8", maxBuffer: ALL_PROCESSES })
      .stdout;

  // The second Ctrl-C and a closed window end the program at once, so nothing can wait for a clean end.
  it.each([
    ["Ctrl-C twice", ["SIGINT", "SIGINT"], 130],
    ["a closed window", ["SIGHUP"], 129],
  ] as const)(
    "leaves no folder and no kernel after %s",
    { timeout: LONG },
    async (_what, signals, code) => {
      const { PATH = "", TMPDIR = "" } = process.env;
      const child = spawn(process.execPath, [join(import.meta.dirname, "../src/bin.ts"), "demo"], {
        env: { PATH, TMPDIR, HOME: folder, HARNESS_KERNEL_BIN: KERNEL },
        stdio: ["ignore", "ignore", "pipe"],
      });
      const ended = once(child, "close");
      let told = "";
      await new Promise<void>((done) => {
        child.stderr.setEncoding("utf8").on("data", (piece: string) => {
          told += piece;
          if (told.includes("accept-edits")) done();
        });
        child.once("close", () => done());
      });
      // The kernel is a child of this demo, and its home lies in the folder of this demo.
      const own = processes().match(new RegExp(`^ *${child.pid} .*--app-home (\\S+)/app `, "m"));
      const world = own?.[1] ?? "";
      expect([basename(world), existsSync(world)]).toEqual([
        expect.stringMatching(/^harness-world-/),
        true,
      ]);
      for (const signal of signals) {
        child.kill(signal);
        // Two signals of one kind that come together count once.
        await new Promise((done) => setTimeout(done, 30));
      }
      expect((await ended)[0]).toBe(code);
      expect(existsSync(world)).toBe(false);
      // The kernel was told to end, and it ends the commands that still run.
      for (let left = 100; left > 0 && processes().includes(world); left -= 1)
        await new Promise((done) => setTimeout(done, 100));
      expect(processes()).not.toContain(world);
      expect(existsSync(world)).toBe(false);
    },
  );
});

it("the recordings are where the program looks for them", () => {
  expect(existsSync(join(DATA, "terminal", "expected-scores.json"))).toBe(true);
});
