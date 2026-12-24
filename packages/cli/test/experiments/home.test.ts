/** The home of an attempt with a kernel of its own (plan §11.6). Every kernel here is a real one, and a stop is a real SIGKILL. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { openHome } from "../../../../evals/experiments/lib/home.ts";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";
import { folder, removeFolders } from "./support.ts";

afterEach(removeFolders);

describe("a home for an attempt", () => {
  it("opens although a kernel that was killed has left its socket there, on which nobody listens", async () => {
    const base = folder("hx-");
    const long = join(base, "home");
    mkdirSync(long, { mode: 0o700 });
    const name = join(base, "first");
    symlinkSync(long, name, "dir");
    const socket = join(long, "run", "kernel.sock");
    const kernel = spawn(kernelBinary(), ["--app-home", name], { stdio: "ignore" });
    while (!existsSync(socket)) await sleep(10);
    const ended = new Promise((done) => kernel.once("exit", done));
    kernel.kill("SIGKILL");
    await ended;
    expect(existsSync(socket)).toBe(true);

    const env = { ...process.env, HARNESS_KERNEL_BIN: kernelBinary() };
    const home = await openHome(long, env, base);
    expect((await home.system.call("run.list", { limit: 1 })).runs).toEqual([]);
    await home.close();
    expect(existsSync(home.path)).toBe(false);
  }, 120_000);

  it("gets a short name also when the folder of the runs has a long one that nobody should guess", async () => {
    const base = join(folder("hx-"), `harness-${"0123456789abcdef".repeat(4)}`, "attempts");
    const long = join(base, "run-0123456789", "attempt-1", "app_home");
    mkdirSync(long, { recursive: true, mode: 0o700 });
    const env = { ...process.env, HARNESS_KERNEL_BIN: kernelBinary() };
    const home = await openHome(long, env);
    expect((await home.system.call("run.list", { limit: 1 })).runs).toEqual([]);
    expect(existsSync(join(long, "state", "ledger.sqlite"))).toBe(true);
    await home.close();
    expect(existsSync(home.path)).toBe(false);
  });
});
