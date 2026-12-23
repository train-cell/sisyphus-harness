/**
 * A kernel that a test program starts does not outlive that program. The program runs as a child process whose code
 * is given on the command line, so no file is written. It starts a kernel through the test support, prints the
 * kernel's pid, and exits; the kernel must be gone after that.
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { makeHome, removeHomes } from "./support/real-kernel.ts";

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

describe("a kernel that a test program starts", () => {
  it("is killed when the program exits", async () => {
    const home = await makeHome();
    const code = `
      const { startKernel } = await import(${JSON.stringify(SUPPORT)});
      const kernel = await startKernel(${JSON.stringify(home)});
      console.log("kernel " + kernel.child.pid);
      process.exit(0);
    `;
    const program = spawn(process.execPath, ["--input-type=module", "--eval", code], {
      stdio: ["ignore", "pipe", "inherit"],
    });
    let output = "";
    program.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    await once(program, "exit");

    const pid = Number(/kernel (\d+)/.exec(output)?.[1]);
    expect(pid).toBeGreaterThan(0);
    const until = Date.now() + 5_000;
    while (alive(pid) && Date.now() < until) {
      await new Promise((done) => {
        setTimeout(done, 25);
      });
    }
    expect(alive(pid)).toBe(false);
  }, 30_000);
});
