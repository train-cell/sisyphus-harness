/** A worker that is lost inside a script: nothing that was finished is lost, and nothing happens twice (plan H1). The worker is a real program, killed with SIGKILL. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { text as allOf } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import type { runTask } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import { takeOver } from "../../runtime/test/support/kernel-run.ts";
import {
  args,
  call as callPart,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { commandCheck } from "./support/checks.ts";
import { type KernelWorld, kernelWorld } from "./support/kernel-world.ts";
import type { WorkerOrder } from "./support/worker-program.ts";
import { read, removeFolders } from "./support/world.ts";

type RunReceipt = Awaited<ReturnType<typeof runTask>>["receipt"];
const PROGRAM = fileURLToPath(new URL("./support/worker-program.ts", import.meta.url));

afterEach(async () => {
  await closeReplays();
  await removeFolders();
});

const script =
  'await tools.write({ path: "ένα.txt", text: "1" }); await tools.write({ path: "δύο.txt", text: "2" }); return "ok"';
/** What is right in every case here: the first change was made. */
const CHECK = commandCheck("cat ένα.txt");

const worker = (order: WorkerOrder) => {
  const child = spawn(process.execPath, [PROGRAM], { stdio: ["pipe", "pipe", "inherit"] });
  child.stdin.end(JSON.stringify(order));
  return child;
};

/** Works until it holds at this place, and is killed there. */
async function killedAt(order: WorkerOrder): Promise<void> {
  const child = worker(order);
  const [line] = (await once(createInterface({ input: child.stdout }), "line")) as [string];
  expect(line).toBe("holds");
  child.kill("SIGKILL");
  if (child.signalCode === null) await once(child, "exit");
  expect(child.signalCode).toBe("SIGKILL");
}

/** The next worker, which gets the run from the kernel and brings it to its end. */
async function goesOn(at: KernelWorld, modelUrl: string): Promise<RunReceipt> {
  const grant = await takeOver(at.system, at.contract.run_id);
  const child = worker({ ...orderOf(at, modelUrl), grant });
  return JSON.parse(await allOf(child.stdout)) as RunReceipt;
}

const orderOf = ({ home, contract, grant }: KernelWorld, modelUrl: string): WorkerOrder => ({
  ...{ appHome: home, contract, grant, modelUrl, holdAt: null },
});

describe("a worker that is lost around the second change of a script", () => {
  it.each([
    ["before the change is written down", "append", "none"],
    ["before the change", "dispatch", "δύο.txt: it did not happen"],
    ["after the change", "settle", "δύο.txt: it happened"],
  ] as const)("%s", { timeout: 60_000 }, async (_when, step, seen) => {
    const at = await kernelWorld({}, { acceptance_checks: [CHECK] }, { isLeft: true });
    const { root } = at;
    const first = await replay("openai", [calls(callPart("c", "code"), args({ script }))]);
    await killedAt({
      ...orderOf(at, first.server.url),
      holdAt: { step, target: "δύο.txt" },
    });
    expect(read(root, "ένα.txt")).toBe("1");
    expect(existsSync(join(root, "δύο.txt"))).toBe(step === "settle");
    const second = await replay("openai", [says(text("Έτοιμο."))]);
    const receipt = await goesOn(at, second.server.url);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(receipt.outstanding_effects).toEqual([]);
    const heard = JSON.stringify(second.server.player.requests[0]);
    if (seen !== "none") expect(heard).toContain(seen);
    expect(heard).toContain("- code, as far as the script came: it happened");
    // The second worker makes no change a second time.
    expect(read(root, "ένα.txt")).toBe("1");
    expect(existsSync(join(root, "δύο.txt"))).toBe(step === "settle");
  });
});
