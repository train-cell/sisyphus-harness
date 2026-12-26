/**
 * The log of the lasting program does not grow without a limit (plan part H, point 2c): a start that finds the log above 1 MiB moves it to
 * `log.txt.1` and begins a log under the limit. Real kernel, real program.
 */
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { EXIT } from "../src/exit.ts";
import { programEnded, removeOwnHome } from "./support/daemon-home.ts";
import { cli } from "./support/terminal.ts";

const MIB = 1024 * 1024;
let at: KernelHome;
let env: Record<string, string>;
const run = (words: string[]) => cli(words, { env });

beforeAll(async () => {
  at = await kernelHome();
  env = { APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
});

afterAll(async () => {
  await run(["daemon", "stop"]);
  await programEnded(at.home);
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  removeOwnHome(at.home);
});

describe("the log of the lasting program", () => {
  it("is moved to log.txt.1 by a start that finds it above 1 MiB, and the new log starts under the limit", async () => {
    const folder = join(at.home, "daemon");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    writeFileSync(join(folder, "log.txt"), "x".repeat(2 * MIB));
    const started = await run(["daemon", "start", "--json"]);
    expect(started.exit).toBe(EXIT.success);
    expect(statSync(join(folder, "log.txt")).size).toBeLessThan(MIB);
    expect(statSync(join(folder, "log.txt.1")).size).toBe(2 * MIB);
  });
});
