/** The program as its own process: pipes, signals and a clean end (plan H12). */
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome, submit } from "../../runtime/test/support/kernel-run.ts";

const PROGRAM = join(import.meta.dirname, "../src/bin.ts");
let at: KernelHome;
const running = new Set<ChildProcess>();

beforeAll(async () => {
  at = await kernelHome();
});

afterAll(async () => {
  for (const child of running) child.kill("SIGKILL");
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

function start(words: string[], input: "pipe" | number = "pipe") {
  const { PATH = "", HOME = "", TMPDIR = "" } = process.env;
  const env = { PATH, HOME, TMPDIR, APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
  const child = spawn(process.execPath, [PROGRAM, ...words], {
    env,
    stdio: [input, "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams;
  running.add(child);
  const said = { out: "", err: "" };
  child.stdout.setEncoding("utf8").on("data", (text: string) => {
    said.out += text;
  });
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    said.err += text;
  });
  const ended = once(child, "close").then(([code, signal]) => {
    running.delete(child);
    return { code, signal };
  });
  return { child, said, ended };
}

/** Until the program has said it. */
async function until(is: () => boolean): Promise<void> {
  while (!is()) await new Promise((done) => setTimeout(done, 20));
}

describe("the program", () => {
  it("answers and ends, also with an open standard input", async () => {
    const { said, ended } = start(["history", "--json"]);
    expect(await ended).toEqual({ code: 0, signal: null });
    // The history lists the runs and the changes that are waiting, and both are empty here.
    expect([JSON.parse(said.out), said.err]).toEqual([{ runs: [], changes: [] }, ""]);
  });

  it("says once that nobody reads what waits at its input, and is quiet about an input without anything", async () => {
    const file = join(at.home, "input.txt");
    for (const [content, times] of [
      ["one line of a log\n", 1],
      ["", 0],
    ] as const) {
      writeFileSync(file, content);
      const input = openSync(file, "r");
      const { said, ended } = start(["run", "explain this"], input);
      closeSync(input);
      // No model is set up in this home, so the task itself does not begin.
      expect((await ended).code).not.toBe(0);
      expect(said.err.split("nothing of the pipe is read")).toHaveLength(times + 1);
    }
  });

  it("gives the exit code of a wrong request", async () => {
    const { said, ended } = start(["watch"]);
    expect((await ended).code).toBe(2);
    expect([said.out, said.err]).toEqual(["", expect.stringContaining("watch needs RUN")]);
  });

  it.each(["SIGINT", "SIGTERM"] as const)(
    "ends at %s while it waits for a pipe that nobody closes, and has changed nothing",
    async (signal) => {
      const { child, said, ended } = start(["run", "-"]);
      // More than a pipe holds: when all of it is gone, the program is at work with the reading.
      child.stdin.write("a word ".repeat(40_000));
      await until(() => child.stdin.writableLength === 0);
      child.kill(signal);
      const { code } = await ended;
      expect([code, said.out]).toEqual([130, ""]);
      expect(said.err).toContain("nothing has changed");
      expect((await at.system.call("run.list", {})).runs).toEqual([]);
    },
  );

  it("leaves a run alone at Ctrl-C, and says how to come back", async () => {
    await submit(at.system, "run-signal");
    const { child, said, ended } = start(["watch", "run-signal", "--jsonl"]);
    await until(() => said.err.includes("run-signal is accepted") || child.exitCode !== null);
    child.kill("SIGINT");
    expect((await ended).code).toBe(130);
    expect(said.err).toContain("the run goes on");
    expect((await at.system.call("run.get", { run_id: "run-signal" })).state).toBe("accepted");
  });

  it("ends quietly when nobody reads any more", async () => {
    await submit(at.system, "run-pipe");
    const { child, said, ended } = start(["watch", "run-pipe", "--jsonl"]);
    child.stdout.destroy();
    await at.owner.call("run.cancel", { command_id: "stop-pipe", run_id: "run-pipe" });
    const { code, signal } = await ended;
    expect([code === 0 || code === 130, signal]).toEqual([true, null]);
    expect(said.err).not.toMatch(/EPIPE|Error/);
  });
});
