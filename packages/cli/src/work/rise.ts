/**
 * A task that costs far more than tasks of its kind usually do is written down as something to look into (plan §8.5), and the person hears
 * of it at once. A failure to write it is no failure of the task.
 */
import { createHash } from "node:crypto";
import type { KernelClient, RouteRecord } from "@harness/protocol";
import { type Spent, spikeIn } from "@harness/router";
import type { Output } from "../output.ts";
import { lessonTries } from "../runs.ts";
import type { Look } from "../show/look.ts";
import type { Job } from "./begin.ts";
import { originOf } from "./learn.ts";

/** How many earlier decisions are looked at for tasks of the same kind. */
const LOOKED_AT = 200;

export async function tellOfRise(
  system: Pick<KernelClient, "call">,
  { grant }: Job,
  output: Pick<Output, "note">,
  look: Pick<Look, "warn">,
): Promise<void> {
  const { run_id, session_id, contract } = grant.run;
  try {
    const { items } = await system.call("route.list", { limit: LOOKED_AT });
    const mine = items.find(({ decision }) => decision.run_id === run_id);
    if (mine === undefined) return;
    const tries = await lessonTries(system);
    const isTask = (one: RouteRecord) => one !== mine && !tries.has(one.decision.run_id);
    const before = items.filter((one) => isTask(one) && isLike(one, mine)).map(spentIn);
    const rise = spikeIn(before, spentIn(mine));
    if (rise === null) return;
    // A job of the clock and a trial are not the person, and nobody may learn from them as if they were.
    const origin_id = await originOf(system, run_id);
    if (origin_id === null) return;
    const { what, now, usual } = rise;
    const { provider_id, model_id } = routeIn(mine);
    await system.call("ledger.record_telemetry", {
      origin_id,
      session_hash: createHash("sha256").update(session_id).digest("hex"),
      project_id: contract.project.project_id,
      model_id,
      provider_id,
      kind: "cost_spike",
      failure_class: what === "usd" ? "cost_rise" : "token_rise",
      artifact_versions: {},
      wall_ms: mine.wall_ms,
      metadata: { run_id, what, now, usual, tasks_before: before.length },
    });
    const times = (now / usual).toFixed(1);
    const unit = what === "usd" ? "money" : "tokens";
    output.note(
      look.warn(
        `! this task used ${times} times as much ${unit} as such tasks usually do. It is written down to be looked into`,
      ),
    );
  } catch (error) {
    output.note(look.warn(`! nobody could compare the cost of this task: ${String(error)}`));
  }
}

const routeIn = ({ decision }: RouteRecord) => {
  const route = decision.eligible.find(({ route_id }) => route_id === decision.selected);
  if (route === undefined) throw new TypeError("the record of a decision has its route");
  return route;
};

/** The same kind of task on the same model. A task that still works has no cost yet. */
function isLike(one: RouteRecord, mine: RouteRecord): boolean {
  const [a, b] = [routeIn(one), routeIn(mine)];
  return (
    one.wall_ms !== null &&
    one.decision.task_class === mine.decision.task_class &&
    a.provider_id === b.provider_id &&
    a.model_id === b.model_id
  );
}

/** Only what is known. The most that a request without an answer can have used would tell of a rise that nobody saw. */
const spentIn = ({ charged }: RouteRecord): Spent => ({
  tokens: charged.tokens - charged.uncertain_tokens,
  usd: charged.cost_usd,
});
