/** What `run` says of a check while it works (plan M1.3). The receipt says each check once more at the end, so a check that nobody can look at and
 * that the task does not need has no line of its own before that. */
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import type { Io } from "../src/io.ts";
import { Output } from "../src/output.ts";
import { EventLines } from "../src/show/events.ts";
import { lookOf } from "../src/show/look.ts";
import { told } from "./tui/support/events.ts";

/** The plain output for one check. */
async function lineOf(check: Record<string, unknown>): Promise<string> {
  const [out, err] = [new PassThrough(), new PassThrough()];
  let text = "";
  out.on("data", (chunk: Buffer) => {
    text += chunk.toString("utf8");
  });
  // stands in: the terminal of the process, because the lines are what is asked here and no command runs.
  const io = {
    ...{ stdin: out, stdout: out, stderr: err, env: { LANG: "en_US.UTF-8" }, cwd: "/" },
    interrupted: new AbortController().signal,
  } as unknown as Io;
  const lines = new EventLines(new Output("human", out, err), lookOf(io, true), false);
  lines.show(told()("status", { phase: "check", ...check }));
  await nextTurn();
  return text;
}

describe("the line of a check while a run works", () => {
  it("leaves out what nobody can look at when the task does not need it, because the receipt says it", async () => {
    const check = {
      check_id: "person",
      outcome: "missing",
      detail: "Nobody but you can say this.",
    };
    expect(await lineOf({ ...check, required: false })).toBe("");
    expect(await lineOf({ ...check, required: true })).toContain("? person: Nobody but you");
  });

  it("says what was looked at, needed or not", async () => {
    const check = { check_id: "tests", detail: "2 of 3 passed" };
    for (const required of [true, false]) {
      expect(await lineOf({ ...check, outcome: "failed", required })).toContain("✗ tests: 2 of 3");
      expect(await lineOf({ ...check, outcome: "passed", required })).toContain("✓ tests: 2 of 3");
    }
  });
});
