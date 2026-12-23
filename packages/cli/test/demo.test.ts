/** The offline demo (plan H12, H14:P0): the real commands over the real kernel, and a judge that nobody tells the answer. */
import { spawnSync } from "node:child_process";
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
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { playDemo } from "../src/demo/play.ts";
import { type DemoReport, demoExit, demoText, demoValue, failuresOf } from "../src/demo/report.ts";
import type { Io } from "../src/io.ts";
import { kernelBinary } from "../src/kernel.ts";
import { lookOf } from "../src/show/look.ts";
import { cli, type Said } from "./support/terminal.ts";

const DATA = fileURLToPath(new URL("../../../evals/dev/demo", import.meta.url));
const KERNEL = kernelBinary({}) ?? "the kernel is not built";
const LONG = 120_000;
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

const played = (data: string) =>
  playDemo({ binary: KERNEL, interrupted: new AbortController().signal, data });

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
    expect(grade?.reasons).toEqual(
      expect.arrayContaining(["CHECK_CLAIM_FALSE", "FIX_NOT_APPLIED", "RUN_NOT_SUCCEEDED"]),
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
    expect(err).toContain("cargo build --release -p harness-kernel");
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
    const { stdout } = spawnSync("ps", ["-axo", "command"], { encoding: "utf8" });
    expect(stdout).not.toContain(temporary);
  });
});

it("the recordings are where the program looks for them", () => {
  expect(existsSync(join(DATA, "terminal", "expected-scores.json"))).toBe(true);
});
