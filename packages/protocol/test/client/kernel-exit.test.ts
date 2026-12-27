/**
 * A kernel that a test program starts does not outlive that program, however the program ends. The program runs as a
 * child process whose code is given on the command line, so no file is written. It starts a kernel through the test
 * support and prints the kernel's pid; then it either exits, or waits until it is killed with SIGKILL, which runs no
 * exit handler. In both cases the kernel must be gone a few seconds later.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { makeHome, removeHomes, startKernel } from "./support/real-kernel.ts";

const SUPPORT = fileURLToPath(new URL("./support/real-kernel.ts", import.meta.url));

afterEach(async () => {
  await removeHomes();
});

/** Whether a process with this pid exists. A killed kernel is reaped by its new parent, so this is polled. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH means that no process has this pid; any other error means that one exists.
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Runs a program with this code and returns it with a function that reads what it has printed so far. */
function runProgram(code: string): { program: ChildProcess; printed: () => string } {
  const program = spawn(process.execPath, ["--input-type=module", "--eval", code], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  let output = "";
  program.stdout?.on("data", (chunk: Buffer) => {
    output += chunk.toString("utf8");
  });
  return { program, printed: () => output };
}

async function waitUntil(condition: () => boolean, withinMs: number): Promise<void> {
  const until = Date.now() + withinMs;
  while (!condition()) {
    if (Date.now() > until) throw new Error("the condition did not hold in time");
    await new Promise((done) => {
      setTimeout(done, 25);
    });
  }
}

async function expectGone(pid: number): Promise<void> {
  await waitUntil(() => !alive(pid), 5_000);
  expect(alive(pid)).toBe(false);
}

function pidIn(output: string): number {
  const pid = Number(/kernel (\d+)/.exec(output)?.[1]);
  expect(pid).toBeGreaterThan(0);
  return pid;
}

describe("a kernel that a test program starts", () => {
  it("is killed when the program exits", async () => {
    const home = await makeHome();
    const code = `
      const { startKernel } = await import(${JSON.stringify(SUPPORT)});
      const kernel = await startKernel(${JSON.stringify(home)});
      console.log("kernel " + kernel.child.pid);
      process.exit(0);
    `;
    const { program, printed } = runProgram(code);
    await once(program, "exit");
    await expectGone(pidIn(printed()));
  }, 30_000);

  it("is killed when the program is killed with SIGKILL", async () => {
    const home = await makeHome();
    const code = `
      const { startKernel } = await import(${JSON.stringify(SUPPORT)});
      const kernel = await startKernel(${JSON.stringify(home)});
      console.log("kernel " + kernel.child.pid);
      setInterval(() => {}, 1_000);
    `;
    const { program, printed } = runProgram(code);
    await waitUntil(() => /kernel \d+/.test(printed()), 20_000);
    const pid = pidIn(printed());
    program.kill("SIGKILL");
    await once(program, "exit");
    await expectGone(pid);
  }, 30_000);

  it("tells why it could not start", async () => {
    const home = await makeHome();
    await writeFile(join(home, "run"), "a file where the kernel needs a folder");
    await expect(startKernel(home)).rejects.toThrow(/with code 3: harness-kernel: .+/);
  }, 30_000);
});
