/** `cancel RUN`: asks the run to stop. What it has begun is brought to an end or stays marked as unknown (plan H12). */
import { randomUUID } from "node:crypto";
import { textOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { endWords, findRun } from "../runs.ts";

const LONGEST = 500;

export const cancel: Command = {
  name: "cancel",
  places: ["RUN"],
  options: { reason: { type: "string" } },
  summary: "stop a run",
  help: `RUN is an ID, the beginning of one, or "last".
  --reason TEXT   a word about it for the record`,
  async run({ given, output, kernel, look }) {
    const reason = textOf(given, "reason");
    if (reason !== undefined && (reason === "" || [...reason].length > LONGEST)) {
      throw new UsageError(`a reason has 1 to ${LONGEST} letters`);
    }
    const owner = await kernel.owner();
    const run_id = await findRun(owner, given.places[0] ?? "");
    const request = { command_id: randomUUID(), run_id };
    const wish = reason === undefined ? request : { ...request, reason };
    const { run } = await owner.call("run.cancel", wish).catch(async (error: unknown) => {
      if (codeOf(error) !== "ERR_INVALID_TRANSITION") throw error;
      const ended = await owner.call("run.get", { run_id });
      throw new UsageError(
        `this run has ended already (${endWords(ended)}), so there is nothing to stop`,
      );
    });
    output.result(run, () => look.warn(`stopped: ${run_id} is ${run.state.replaceAll("_", " ")}`));
    return EXIT.success;
  },
};
