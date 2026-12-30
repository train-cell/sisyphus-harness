/**
 * The check of a model whose key only the kernel has (plan H8, §16.4). The kernel sends a request for a run alone, and each one needs a
 * reservation. So the check is a small run: it has no tool, changes nothing, and its record says what it was.
 */
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";
import {
  KernelRunStore,
  NO_USE,
  type ProviderAdapter,
  type RunGrant,
  receiptOf,
  type TaskContract,
} from "@harness/runtime";
import { giveUp, newRunId } from "./begin.ts";
import { adapterOf, type KnownModel } from "./provider.ts";

/** Ten small requests need far less. More than this says that something goes in circles. */
const MOST_TOKENS = 200_000;
/** A model may first have to be loaded, and a small computer writes slowly. */
const MOST_WALL_MS = 3_600_000;
const CHECK = "answers";
const PROJECT = "model-check";

export interface CheckPlace {
  readonly appHome: string;
  readonly system: Pick<KernelClient, "call">;
  readonly model: KnownModel;
}

/** Does something with a model that is asked through the kernel. The run ends with it, however it goes. */
export async function throughKernel<T>(place: CheckPlace, work: Work<T>): Promise<T> {
  // Every run has a project. This one is an empty folder.
  const root = await realpath(await mkdtemp(join(tmpdir(), `${PROJECT}-`)));
  try {
    return await inRun(place, root, work);
  } finally {
    // intentionally ignored: an empty folder that stays among the temporary files harms nobody
    await rmdir(root).catch(() => undefined);
  }
}

type Work<T> = (provider: ProviderAdapter) => Promise<T>;

/** A check that was killed has ended nothing, and nobody goes on with it. So the next one closes it. */
async function closeLost(system: CheckPlace["system"]): Promise<void> {
  const { runs } = await system.call("run.list", { project_id: PROJECT, open: true });
  for (const { run_id } of runs) {
    const closing = system.call("run.close", { run_id, command_id: randomUUID() });
    await closing.catch(() => undefined); // intentionally ignored: a check that is at work elsewhere stays open
  }
}

async function inRun<T>(
  { appHome, system, model }: CheckPlace,
  root: string,
  work: Work<T>,
): Promise<T> {
  await closeLost(system);
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "eval", mode: "ask", model_profile: model.name },
    ...{ project_id: PROJECT, repo_root: root },
  });
  const run_id = newRunId();
  const contract = contractOf(root, model, { run_id, session_id });
  const grant = await system.call("run.submit", {
    ...{ contract, command_id: run_id, origin_id: "eval_run" },
  });
  try {
    const store = await KernelRunStore.connect({ appHome, grant });
    return await inStore(store, { appHome, model, grant, contract }, work).finally(() =>
      store.close(),
    );
  } catch (error) {
    await giveUp(system, run_id);
    throw error;
  }
}

interface Begun extends Pick<CheckPlace, "appHome" | "model"> {
  readonly grant: RunGrant;
  readonly contract: TaskContract;
}

async function inStore<T>(
  store: KernelRunStore,
  { appHome, model, grant, contract }: Begun,
  work: Work<T>,
): Promise<T> {
  await store.open();
  const payload = { phase: "model_check", model: model.name };
  await store.append({ type: "status", payload, nextState: "running" });
  const paid = new Paid(store, adapterOf(model, { appHome, grant }), model.info.id);
  const done = await work(paid.adapter);
  await paid.settle();
  const receipt = receiptOf(contract, {
    stop: null,
    results: [{ check_id: CHECK, outcome: "passed", detail: "the check came to its end" }],
    answer: [],
    ...(await store.account()),
    canRewind: await store.canRewind(),
    usage: NO_USE,
    startedUtc: grant.run.created_at,
    nowMs: Date.now(),
  });
  await store.append({ type: "status", payload: { phase: "verify" }, nextState: "verifying" });
  await store.finish(receipt);
  return done;
}

const contractOf = (
  root: string,
  { name, privacy }: KnownModel,
  whose: Pick<TaskContract, "run_id" | "session_id">,
): TaskContract => ({
  ...whose,
  project: { project_id: PROJECT, root, display_name: "Check of a model" },
  base_revision: null,
  contract_revision: 1,
  goal: `Ask ${name} ten small things, to see whether its server does all that a run needs`,
  acceptance_checks: [
    {
      ...{ check_id: CHECK, kind: "person", required: false },
      description: "What was found stands in the answer of the command",
      target: "Can this model work here?",
    },
  ],
  ...{ mode: "ask", editable_scope: [], tool_classes: [], privacy },
  caps: { max_tokens: MOST_TOKENS, max_wall_ms: MOST_WALL_MS },
});

/** Reserves for each request, and settles it when the next one begins: whoever asks here asks one thing after the other. */
class Paid {
  readonly adapter: ProviderAdapter;
  readonly #store: KernelRunStore;
  readonly #provider: ProviderAdapter;
  #attempts = 0;
  #open: { readonly chargeId: string; readonly usage: () => Usage } | null = null;

  constructor(store: KernelRunStore, provider: ProviderAdapter, modelId: string) {
    this.#store = store;
    this.#provider = provider;
    this.adapter = {
      id: provider.id,
      dialects: provider.dialects,
      local: provider.local,
      toolCallSignal: provider.toolCallSignal,
      usageDialect: provider.usageDialect,
      model: (id) => provider.model(id),
      listModels: async (signal, _chargeId, reads, key) =>
        provider.listModels(signal, await this.#reserve(modelId, 0, () => null), reads, key),
      stream: (request) => {
        const attempt = provider.stream({
          ...request,
          admit: async (weight) => {
            const admitted = await request.admit(weight);
            if (admitted === null) return null;
            const most = weight.tokens + admitted.maxOutputTokens;
            const usage = () => attempt.wire().usage;
            return { ...admitted, chargeId: await this.#reserve(request.model.id, most, usage) };
          },
        });
        return attempt;
      },
    };
  }

  async #reserve(modelId: string, tokensHigh: number, usage: () => Usage): Promise<string> {
    await this.settle();
    this.#attempts += 1;
    const chargeId = await this.#store.reserve({
      ...{ attempt: this.#attempts, turn: 0, providerId: this.#provider.id },
      ...{ modelId, tokensHigh, costUsdHigh: 0 },
    });
    this.#open = { chargeId, usage };
    return chargeId;
  }

  async settle(): Promise<void> {
    const open = this.#open;
    this.#open = null;
    if (open === null) return;
    const said = open.usage();
    const input = said?.inputTotal ?? null;
    const output = said?.output ?? null;
    const tokens = input === null || output === null ? null : input + output;
    await this.#store.settleCharge(open.chargeId, {
      ...{ outcome: "used", tokens, costUsd: 0, inputTokens: input },
      atMost: { tokens: null, costUsd: 0 },
    });
  }
}

type Usage = ReturnType<ReturnType<ProviderAdapter["stream"]>["wire"]>["usage"];
