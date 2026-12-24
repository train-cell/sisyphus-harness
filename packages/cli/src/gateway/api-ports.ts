/** What the local API needs of this program: its models, its tools and its way to begin a run (plan H9, D42). */
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { ApiError, type ApiPorts } from "@harness/gateways";
import { BRAND, type KernelClient } from "@harness/protocol";
import { messageOf } from "../cause.ts";
import { NotBegun } from "../errors.ts";
import { EXIT, exitOfError } from "../exit.ts";
import type { Io } from "../io.ts";
import { isLoopback, MODELS_FILE, readModels } from "../models/settings.ts";
import { withoutHome } from "../output.ts";
import { takenOver } from "../runs.ts";
import { askForRun } from "../work/ask-for-run.ts";
import { TOOL_KINDS } from "../work/contract.ts";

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
    begin: async ({ goal, model, tools }, signal) => {
      const interrupted = AbortSignal.any([io.interrupted, signal]);
      const all = [
        ...words,
        ...(localOnly ? ["--local-only"] : []),
        ...(model === null ? [] : [`--model=${model}`]),
        ...(tools === null ? [] : ["--tools", tools.length === 0 ? "none" : tools.join(",")]),
      ];
      try {
        return await askForRun({ env: io.env, interrupted }, root, all, goal);
      } catch (error) {
        throw refusalOf(error, io.env.HOME);
      }
    },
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

/** Why no run has begun, for a program. It gets the same sentence as somebody at a terminal, without the name of the home folder. */
function refusalOf(error: unknown, home: string | undefined): ApiError {
  const message = withoutHome(messageOf(error), home);
  // There was a run already. Asking again by itself would make one more of them each time.
  if (error instanceof NotBegun)
    return new ApiError({ status: 503, code: "service_unavailable", message, hasBegun: true });
  switch (exitOfError(error)) {
    case EXIT.invalidRequest:
      return new ApiError({ status: 400, code: "invalid_request", message });
    case EXIT.denied:
    case EXIT.personNeeded:
      return new ApiError({ status: 403, code: "not_allowed", message });
    case EXIT.budgetExhausted:
      return new ApiError({ status: 429, code: "insufficient_quota", message, hasBegun: true });
    case EXIT.reconcile:
      // Nobody knows whether it has begun, so nobody may simply ask once more.
      return new ApiError({ status: 503, code: "outcome_unknown", message, hasBegun: true });
    default:
      return new ApiError({ status: 503, code: "service_unavailable", message });
  }
}
