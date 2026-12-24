/** Works on a run as the program does: `connectHooks`, the tools that ask their hooks themselves, the record and the checks. */
import {
  KernelRunStore,
  type ProviderAdapter,
  type RunGrant,
  type TaskContract,
} from "@harness/runtime";
import { KernelTools } from "../../../tools/src/kernel/access.ts";
import { ToolRegistry } from "../../../tools/src/registry.ts";
import { RunTools } from "../../../tools/src/run/run-tools.ts";
import { ALL_OFF } from "../../../tools/src/settings.ts";
import { checksOf } from "../../../tools/test/support/checks.ts";
import type { RunHooks } from "../../src/hooks.ts";
import { type HookedResult, runWithHooks } from "../../src/run.ts";
import { toolHooks } from "../../src/tools.ts";
import { hooksFor, type Scene } from "./support.ts";

export async function workOn(
  at: Scene,
  { contract, grant }: { readonly contract: TaskContract; readonly grant: RunGrant },
  provider: ProviderAdapter,
): Promise<{ readonly result: HookedResult; readonly hooks: RunHooks }> {
  const store = await KernelRunStore.connect({ appHome: at.home, grant });
  const kernel = await KernelTools.connect({ appHome: at.home, run: grant.run });
  const { hooks } = await hooksFor(at, grant.run);
  const tools = new RunTools({
    ...{ contract, kernel, record: store, registry: new ToolRegistry(), settings: ALL_OFF },
    hooks: toolHooks(hooks),
  });
  try {
    const result = await runWithHooks(
      contract,
      {
        ...{ provider, modelId: "replay-model", systemPrompt: "Είσαι βοηθός." },
        ...{ host: tools, gate: tools, checks: checksOf(contract, kernel), store },
      },
      { hooks, aroundTools: false },
    );
    return { result, hooks };
  } finally {
    tools.close();
    kernel.close();
    await store.close();
  }
}
