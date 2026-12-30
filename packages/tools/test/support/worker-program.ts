/**
 * A worker with the tools of this package, as a program of its own, so that a test can kill it. It reads what to do from its standard input.
 * At the place where it is told to hold it says so and stands still, and the test ends it there with SIGKILL.
 */
import { text } from "node:stream/consumers";
import { KernelRunStore, type RunGrant, runTask, type TaskContract } from "@harness/runtime";
import { adapterFor } from "../../../runtime/test/support/replay.ts";
import { KernelTools } from "../../src/kernel/access.ts";
import { ToolRegistry } from "../../src/registry.ts";
import type { RunRecord } from "../../src/run/inside.ts";
import { RunTools } from "../../src/run/run-tools.ts";
import { ALL_OFF } from "../../src/settings.ts";
import { checksOf } from "./checks.ts";

export interface WorkerOrder {
  readonly appHome: string;
  readonly grant: RunGrant;
  readonly contract: TaskContract;
  readonly modelUrl: string;
  /** Null: nowhere. */
  readonly holdAt: Hold | null;
}

export type Hold =
  /** Right before this is written down about a change of this file, by a call or by a script. */
  | { readonly step: keyof RunRecord; readonly target: string }
  /** Right after an event of this phase is in the record. */
  | { readonly phase: string };

export const HOLDS = "holds";

const { appHome, grant, contract, modelUrl, holdAt } = JSON.parse(
  await text(process.stdin),
) as WorkerOrder;
const store = await KernelRunStore.connect({ appHome, grant });
const kernel = await KernelTools.connect({ appHome, run: grant.run });

const stand = async (): Promise<void> => {
  process.stdout.write(`${HOLDS}\n`);
  // Held by a timer, because a program with nothing to wait for would end.
  await new Promise((done) => setTimeout(done, 600_000));
};
const hold = async (step: keyof RunRecord, target: string | undefined): Promise<void> => {
  if (holdAt === null || !("step" in holdAt)) return;
  if (holdAt.step === step && holdAt.target === target) await stand();
};
const targets = new Map<string, string>();
const { append, dispatch, settle, withoutKeys } = store;
// watches: the real steps of the record, and at one of them this program stands still.
Object.assign(store, {
  append: async (event) => {
    const [effect] = event.effects ?? [];
    await hold("append", effect?.target);
    const written = await append.call(store, event);
    const [id] = written.effectIds;
    if (effect !== undefined && id !== undefined) targets.set(id, effect.target);
    if (holdAt !== null && "phase" in holdAt && event.payload.phase === holdAt.phase) await stand();
    return written;
  },
  dispatch: async (id) => {
    await hold("dispatch", targets.get(id));
    return dispatch.call(store, id);
  },
  settle: async (id, outcome) => {
    await hold("settle", targets.get(id));
    return settle.call(store, id, outcome);
  },
  withoutKeys: (asked) => withoutKeys.call(store, asked),
} satisfies RunRecord);
const tools = new RunTools({
  ...{ contract, kernel, record: store, registry: new ToolRegistry() },
  settings: { ...ALL_OFF, codeMode: true },
});
const { receipt } = await runTask(contract, {
  provider: adapterFor("openai", modelUrl),
  modelId: "replay-model",
  systemPrompt: "-",
  host: tools,
  gate: tools,
  store,
  checks: checksOf(contract, kernel),
});
await store.close();
kernel.close();
tools.close();
process.stdout.write(`${JSON.stringify(receipt)}\n`);
