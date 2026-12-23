/** A whole run of the runtime in the memory of the test, with hooks around it. */
import { MemoryRunStore, type RunDeps, type TaskContract } from "@harness/runtime";
import { replay, says, text } from "../../../runtime/test/support/replay.ts";
import {
  allowAll,
  contractOf,
  passes,
  TestClock,
  World,
} from "../../../runtime/test/support/task.ts";
import type { RunHooksOptions } from "../../src/hooks.ts";
import { type HookedRunOptions, runWithHooks } from "../../src/run.ts";
import { type Act, allow, hooksOf, type TestHook } from "./world.ts";

export const END = says(text("Έτοιμο."));

interface Given {
  readonly turns?: unknown[];
  readonly contract?: Partial<TaskContract>;
  readonly store?: MemoryRunStore;
  readonly deps?: Partial<RunDeps>;
  readonly options?: Partial<HookedRunOptions>;
  readonly hooks?: Partial<RunHooksOptions>;
}

export async function hooked(all: TestHook[], given: Given = {}) {
  const { adapter, bodies } = await replay("openai", given.turns ?? [END]);
  const clock = new TestClock();
  const contract = contractOf(given.contract);
  const store = given.store ?? new MemoryRunStore(contract, () => clock.now());
  const world = new World();
  const test = hooksOf(all, given.hooks);
  const result = await runWithHooks(
    contract,
    {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: "Είσαι βοηθός.",
      host: world,
      gate: allowAll,
      checks: passes,
      random: () => 0.5,
      projectExists: async () => true,
      clock,
      store,
      ...given.deps,
    },
    { hooks: test.hooks, ...given.options },
  );
  const events = test.runner.asked.map(({ input }) => input.event);
  return { ...test, result, store, world, bodies, events, clock };
}

/** A hook whose sandbox gives no answer. The kernel then has an effect of the run that nobody knows the end of. */
export function lost(): { readonly store: MemoryRunStore; readonly act: Act } {
  const clock = new TestClock();
  const store = new MemoryRunStore(contractOf(), () => clock.now());
  const act = async () => {
    const effects = [{ kind: "process_exec", target: "/Users/example/demo" }];
    const { effectIds } = await store.append({ type: "status", payload: {}, effects });
    await store.dispatch(effectIds[0] ?? "");
    await store.settle(effectIds[0] ?? "", "unknown");
    throw new Error("the sandbox did not end");
  };
  return { store, act };
}

/** A hook that hears nothing of its end. `end` lets it go. */
export function deaf() {
  const over = Promise.withResolvers<void>();
  const asked = Promise.withResolvers<void>();
  const act: Act = async () => {
    asked.resolve();
    await over.promise;
    return allow();
  };
  return { act, asked: asked.promise, end: () => over.resolve() };
}

/** Moves the time in small steps until the work is done, so that no test waits for a clock on the wall. */
export async function whilePassing<T>(
  clock: TestClock,
  stepMs: number,
  work: Promise<T>,
): Promise<T> {
  let isOver = false;
  const over = work.finally(() => {
    isOver = true;
  });
  while (!isOver) {
    await new Promise((done) => setImmediate(done));
    clock.pass(stepMs);
  }
  return over;
}
