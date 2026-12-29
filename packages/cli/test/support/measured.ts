/** A finished measurement of a model with the speed that a test wants. The functions of the ledger itself write it down. */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type { ContractTypes } from "@harness/protocol";
import { KernelRunStore } from "@harness/runtime";
import { kernelBinary } from "../../../protocol/test/client/support/real-kernel.ts";
import { contractOf } from "../../../runtime/test/support/contract.ts";
import type { KernelHome } from "../../../runtime/test/support/kernel-run.ts";
import { readModels } from "../../src/models/settings.ts";
import { chooseModel, type KnownModel, meet } from "../../src/work/provider.ts";

type Speed = ContractTypes["AbilityReceipt"]["speed"];

/** So many words in a second it gives alone, and so many to each one when several ask at once. */
export const speedOf = (one: number | null, ...more: [number, number | null][]): Speed => ({
  ttft_ms: null,
  tokens_per_second: one,
  at_once: more.map(([requests, tokens_per_second]) => ({
    requests,
    ttft_ms: null,
    tokens_per_second,
  })),
});

/** One exercise was done by a real run. */
export async function measured(
  { system, home }: KernelHome,
  { name, provider, info, facts }: Pick<KnownModel, "name" | "provider" | "info" | "facts">,
  speed: Speed,
): Promise<void> {
  const project_id = "model-measurement";
  const { session_id } = await system.call("ledger.session_create", {
    ...{ surface: "eval", mode: "accept_edits", model_profile: name, project_id },
  });
  const project = { project_id, root: "/tmp", display_name: "exam" };
  // It names the measurement, and a test can make one after the other.
  const seed = randomBytes(32).toString("hex");
  const run_id = `run-exam-${seed.slice(0, 8)}`;
  const contract = contractOf({ run_id, session_id, project });
  const grant = await system.call("run.submit", { contract, origin_id: "eval_run" });
  const store = await KernelRunStore.connect({ appHome: home, grant });
  await store.append({ type: "status", payload: { phase: "setup", model_version: facts.version } });
  await store.close();
  await system.call("run.cancel", { run_id });
  const asked = {
    ...{ provider_id: provider.id, model_id: info.id },
    ...{ version: facts.version, quantization: facts.quantization },
  };
  const { rules } = await system.call("ability.level", asked);
  if (rules === null) throw new Error("this build has no rules");
  const why = "it was stopped";
  const told = {
    model: { ...asked, revision: facts.revision },
    suite: { ...rules.suite, seed },
    attempts: [{ run_id, family: "small_change", exercise: 0, why }],
    speed,
  };
  const probe = join(dirname(kernelBinary()), "exam-probe");
  const { status, stderr } = spawnSync(probe, [join(home, "state", "ledger.sqlite")], {
    ...{ input: JSON.stringify(told), encoding: "utf8" },
  });
  if (status !== 0) throw new Error(`the measurement was not kept: ${stderr}`);
}

/** The model that a home asks when nobody names one, as its server says that it is. */
export const chosenAt = async ({ home }: Pick<KernelHome, "home">): Promise<KnownModel> =>
  meet(chooseModel(await readModels(home), undefined), new AbortController().signal);

/** The chosen model gives the most words when four ask it at once, so no run of this home waits for its turn at it. */
export const roomForFour = async (at: KernelHome): Promise<void> =>
  measured(at, await chosenAt(at), speedOf(40, [2, 30], [4, 20]));
