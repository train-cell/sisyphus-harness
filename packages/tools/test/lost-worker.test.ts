/** A worker that is lost inside a script: nothing that was finished is lost, and nothing happens twice (plan H1). */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemoryRunStore, runTask, type TaskContract } from "@harness/runtime";
import { afterEach, describe, expect, it } from "vitest";
import {
  args,
  call as callPart,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { ToolRegistry } from "../src/registry.ts";
import { RunTools, type RunToolsOptions } from "../src/run/run-tools.ts";
import { ALL_OFF } from "../src/settings.ts";
import { contractFor, folderWith, ListKernel, read, removeFolders } from "./support/world.ts";

afterEach(async () => {
  await closeReplays();
  removeFolders();
});

const script =
  'await tools.write({ path: "ένα.txt", text: "1" }); await tools.write({ path: "δύο.txt", text: "2" }); return "ok"';

async function work(
  contract: TaskContract,
  store: MemoryRunStore,
  record: RunToolsOptions["record"],
  turns: unknown[],
) {
  const tools = new RunTools({
    contract,
    kernel: new ListKernel(),
    registry: new ToolRegistry(),
    record,
    settings: { ...ALL_OFF, codeMode: true },
  });
  const { adapter, bodies } = await replay("openai", turns);
  const result = await runTask(contract, {
    provider: adapter,
    modelId: "replay-model",
    systemPrompt: "-",
    host: tools,
    gate: tools,
    store,
    checks: { run: async ({ check_id }) => ({ check_id, outcome: "passed", detail: "ok" }) },
  });
  return { result, bodies };
}

const gone = () => Object.assign(new Error("the worker is gone"), { code: "ERR_STALE_LEASE" });

describe("a worker that is lost around the second change of a script", () => {
  it.each([
    ["before the change is written down", "append", "none"],
    ["before the change", "dispatch", "δύο.txt: it did not happen"],
    ["after the change", "settle", "δύο.txt: it happened"],
  ] as const)("%s", async (_when, point, seen) => {
    const root = folderWith();
    const contract = contractFor(root);
    const first = new MemoryRunStore(contract);
    // From this point on the worker reaches nobody, with whatever it wants to write.
    let isGone = false;
    let dispatched = 0;
    let settled = 0;
    const isPoint = (name: string, given: unknown): boolean => {
      if (name === "append" && point === "append") {
        const { effects = [] } = given as { effects?: readonly { target: string }[] };
        return effects.some(({ target }) => target === "δύο.txt");
      }
      if (name === "dispatch") dispatched += 1;
      if (name === "settle") settled += 1;
      // The first effect is the script itself, the second one its first change.
      return name === point && (point === "dispatch" ? dispatched === 3 : settled === 2);
    };
    const lost = new Proxy(first, {
      get(store, name) {
        const own: unknown = Reflect.get(store, name, store);
        if (typeof own !== "function") return own;
        return async (...given: unknown[]) => {
          isGone ||= isPoint(String(name), given[0]);
          if (isGone) throw gone();
          return Reflect.apply(own, store, given);
        };
      },
    });
    const turns = [calls(callPart("c", "code"), args({ script })), says(text("Έτοιμο."))];
    await expect(work(contract, lost, lost, turns)).rejects.toMatchObject({
      code: "ERR_STALE_LEASE",
    });
    expect(read(root, "ένα.txt")).toBe("1");
    expect(existsSync(join(root, "δύο.txt"))).toBe(point === "settle");
    const second = first.takeOver();
    const { result, bodies } = await work(contract, second, second, [says(text("Έτοιμο."))]);
    expect(result.receipt.terminal_state).toBe("succeeded");
    expect(result.receipt.outstanding_effects).toEqual([]);
    if (seen !== "none") expect(bodies[0]).toContain(seen);
    expect(bodies[0]).toContain("- code, as far as the script came: it happened");
    expect(existsSync(join(root, "δύο.txt"))).toBe(point === "settle");
  });
});
