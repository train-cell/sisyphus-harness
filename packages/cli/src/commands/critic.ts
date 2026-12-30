/**
 * `evolve critic`: a model reads the two versions of a change and says of each whether it may be used (plan §10.3, §11.4, H11). The
 * kernel makes the question and does not say which version is the new one. Its answer is read from the record of the run by the gate, and
 * not from here.
 */
import { randomUUID } from "node:crypto";
import { BRAND } from "@harness/protocol";
import type { Kind } from "../bench/model/attempt.ts";
import type { Command, Invocation } from "../command.ts";
import { Refused, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { ASKS, askAlone } from "../work/ask-alone.ts";
import { mayRead } from "../work/kept-words.ts";

/** It reads and answers. Everything that it has to know is in the question. */
const CRITIC: Kind = {
  project_id: "change-critic",
  title: "Two versions",
  mode: "ask",
  tools: [],
  // The trial of the change pays for it. It has a folder of its own, so it cannot stand below the run of the trial.
  origin_id: "evolve_trial",
  judged: {
    by: "gate",
    how: "The promotion gate reads the answer",
    question: "May both versions be used?",
  },
};
/** The longest question of the gate fits several times. */
const LIMITS = { time_limit_s: 900, token_limit: 200_000 };

export const evolveCritic: Command = {
  name: "evolve critic",
  isHidden: true,
  places: ["CANDIDATE", "EXPERIMENT"],
  options: ASKS,
  summary: "let a model look for a reason against a change",
  help: `The engine calls this when a change has passed the open tasks. The model hears neither which version is the new one nor who has written
it, and it can only stop a change. What it says is in the record of its run, and the gate reads it there.

  --model NAME     PROVIDER/MODEL. Best one that has written no part of the change
  --yes            a model that is paid or not on this computer needs this
  --max-cost USD   the most that the answer may cost`,
  run: critic,
};

async function critic(invocation: Invocation): Promise<ExitCode> {
  const [candidate_id, experiment_id] = invocation.given.places;
  if (candidate_id === undefined || experiment_id === undefined)
    throw new UsageError("say which candidate and which experiment");
  const { model, done } = await askAlone(invocation, {
    ...{ work: "critic", kind: CRITIC, limits: LIMITS },
    prompt: async (system, model) => {
      if (!(await mayRead(system, invocation.kernel.appHome, candidate_id, model)))
        throw new Refused(
          "ERR_WORDS_STAY",
          `nothing was sent to ${model.name}: it does not work on this computer, and this change has words of yours that may not go there. Let a model here be measured, and it judges: ${BRAND.command} bench model PROVIDER/MODEL`,
        );
      const asked = { candidate_id, experiment_id, command_id: randomUUID() };
      return (await system.call("promotion.ask_critic", asked)).goal;
    },
  });
  const { runId: run_id, usage, stoppedBy: stopped_by } = done;
  invocation.output.result({ run_id, usage, stopped_by }, () =>
    stopped_by === null ? `${model.name} has answered.` : stopped_by,
  );
  return stopped_by === null ? EXIT.success : EXIT.failedCheck;
}
