/**
 * A worker as a program of its own, so that a test can kill it. It reads what to do from its standard input, and says in
 * the log when it has come to the point where it holds still.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { text } from "node:stream/consumers";
import { KernelRunStore, type RunGrant } from "../../src/kernel/kernel-store.ts";
import type { TaskContract } from "../../src/loop/ports.ts";
import { runTask } from "../../src/loop/run-task.ts";
import { FolderHost } from "./folder-host.ts";
import { adapterFor } from "./replay.ts";
import { allowAll, passes } from "./task.ts";

export interface WorkerOrder {
  readonly appHome: string;
  readonly grant: RunGrant;
  readonly contract: TaskContract;
  readonly modelUrl: string;
  readonly folder: string;
  readonly log: string;
  /** Where it holds still: around its first write, or when it looks at a write of another worker. Null: nowhere. */
  readonly holdAt: "before" | "after" | "look" | null;
  /** It starts a program that lives longer than itself, as a tool may do, and logs its number. */
  readonly leavesChild?: boolean;
}

const order = JSON.parse(await text(process.stdin)) as WorkerOrder;
const store = await KernelRunStore.connect({ appHome: order.appHome, grant: order.grant });
const host = new FolderHost(order.folder, order.log, async (point) => {
  if (point !== order.holdAt) return;
  if (order.leavesChild === true) {
    const wait = ["-e", "setTimeout(() => {}, 600_000)"];
    const child = spawn(process.execPath, wait, { detached: true, stdio: "ignore" });
    appendFileSync(order.log, `child ${child.pid}\n`);
  }
  appendFileSync(order.log, `holds ${point}\n`);
  // Held by a timer, because a program with nothing to wait for would end.
  await new Promise((done) => setTimeout(done, 600_000));
});
const { receipt } = await runTask(order.contract, {
  provider: adapterFor("openai", order.modelUrl),
  modelId: "replay-model",
  systemPrompt: "Είσαι βοηθός.",
  host,
  gate: allowAll,
  checks: passes,
  store,
  projectExists: async () => true,
});
await store.close();
process.stdout.write(`${JSON.stringify(receipt)}\n`);
