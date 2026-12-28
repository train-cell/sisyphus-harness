/** What the local API needs of this program: its models, its tools and its way to begin a run (plan H9, D42). */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ApiPorts } from "@harness/gateways";
import { BRAND, type KernelClient } from "@harness/protocol";
import type { Io } from "../io.ts";
import { isLoopback, MODELS_FILE, readModels } from "../models/settings.ts";
import { takenOver } from "../runs.ts";
import { TOOL_KINDS } from "../work/contract.ts";
import { beginRun } from "./begin.ts";

export interface ApiPortsOptions {
  readonly io: Pick<Io, "env" | "interrupted">;
  readonly appHome: string;
  readonly system: KernelClient;
  /** The project in which every run of this server works. */
  readonly root: string;
  /** Options of `run` that the owner has chosen for all of them: mode, limits, and whether anything may leave this computer. */
  readonly words: readonly string[];
  readonly localOnly: boolean;
}

export function apiPorts(options: ApiPortsOptions): ApiPorts {
  const { io, appHome, system, root, words, localOnly } = options;
  return {
    models: () => modelsIn(appHome, localOnly),
    tools: Object.keys(TOOL_KINDS),
    begin: ({ goal, model, tools }, signal) =>
      beginRun(
        { io, root, words, localOnly },
        [
          // The goal has all that was said in it, also by a model and by whoever wrote to the other program.
          "--no-attachments",
          ...(model === null ? [] : [`--model=${model}`]),
          ...(tools === null ? [] : ["--tools", tools.length === 0 ? "none" : tools.join(",")]),
        ],
        goal,
        signal,
      ),
    next: (run) => takenOver(system, run),
    command: BRAND.command,
  };
}

async function modelsIn(appHome: string, localOnly: boolean) {
  const { providers } = await readModels(appHome);
  if (providers.length === 0) return [];
  const created = Math.floor((await stat(join(appHome, MODELS_FILE))).mtimeMs / 1_000);
  return providers
    .filter(({ base_url }) => !localOnly || isLoopback(new URL(base_url)))
    .flatMap(({ id, models }) => models.map((model) => ({ id: `${id}/${model.id}`, created })));
}
