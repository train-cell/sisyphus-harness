/**
 * Whether a run may begin with this model and this project (plan 5.4, H8: "An unavailable local model cannot trigger an
 * external request"). It is decided before anything is sent. The answer is the state reason of the run, or null.
 */
import { stat } from "node:fs/promises";
import { RuntimeError } from "../errors.ts";
import type { ModelInfo, ProviderAdapter } from "../providers/types.ts";
import type { TaskContract, ToolSpec } from "./ports.ts";
import type { Spend } from "./spend.ts";

export type Refusal = "provider_not_allowed" | "model_unknown" | "cost_unknown" | "project_missing";

export function mayUse(contract: TaskContract, provider: ProviderAdapter): boolean {
  const { local_only, allowed_providers } = contract.privacy;
  if (provider.local)
    return allowed_providers.length === 0 || allowed_providers.includes(provider.id);
  return !local_only && allowed_providers.includes(provider.id);
}

export async function admit(
  contract: TaskContract,
  provider: ProviderAdapter,
  model: ModelInfo | null,
  spend: Spend | null,
  projectExists: (root: string) => Promise<boolean>,
): Promise<Refusal | null> {
  if (!mayUse(contract, provider)) return "provider_not_allowed";
  if (model === null || spend === null) return "model_unknown";
  if (!spend.costCanBeLimited) return "cost_unknown";
  if (!(await projectExists(contract.project.root))) return "project_missing";
  return null;
}

export async function isFolder(root: string): Promise<boolean> {
  try {
    return (await stat(root)).isDirectory();
  } catch {
    // intentionally ignored: not there and not readable are the same for a run that has to work in it
    return false;
  }
}

/** What every provider takes as the name of a tool. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The tools that the contract gives to the run. A plan changes nothing, so it gets none that could. */
export function offeredTools(contract: TaskContract, tools: readonly ToolSpec[]): ToolSpec[] {
  if (new Set(tools.map((tool) => tool.name)).size !== tools.length) {
    throw new RuntimeError("ERR_TOOL_HOST", "two tools have the same name");
  }
  if (!tools.every((tool) => TOOL_NAME.test(tool.name))) {
    throw new RuntimeError("ERR_TOOL_HOST", "a tool has a name that no provider takes");
  }
  return tools.filter(
    (tool) =>
      contract.tool_classes.includes(tool.toolClass) && !(contract.mode === "plan" && tool.changes),
  );
}
