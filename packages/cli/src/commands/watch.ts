/** `watch RUN`: follows a run that somebody else works on (plan H12). Leaving it changes nothing for the run. */
import { BRAND } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted } from "../errors.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { findRun } from "../runs.ts";
import { EventLines } from "../show/events.ts";
import { receiptText } from "../show/receipt.ts";

export const watch: Command = {
  name: "watch",
  places: ["RUN"],
  options: { after: { type: "string" } },
  summary: "follow a run live, or read again what it did",
  help: `RUN is an ID, the beginning of one, or "last".
  --after N   begin after event N
Ctrl-C leaves the run alone: it goes on.`,
  run: followToEnd,
};

async function followToEnd(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const system = await kernel.system();
  const runId = await findRun(system, given.places[0] ?? "");
  const before = await system.call("run.get", { run_id: runId });
  if (before.receipt === undefined) {
    output.note(
      look.quiet(`${runId} is ${before.state.replaceAll("_", " ")}. Ctrl-C leaves it alone`),
    );
  }
  const lines = new EventLines(output, look);
  const signal = AbortSignal.any([io.interrupted, output.closed.signal]);
  const after = numberOf(given, "after") ?? 0;
  try {
    for await (const event of system.follow(runId, after, { signal })) lines.show(event);
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  lines.endText();
  if (output.closed.signal.aborted) return EXIT.success;
  if (signal.aborted)
    throw new Interrupted(`the run goes on. Come back with: ${BRAND.command} watch ${runId}`);
  const run = await system.call("run.get", { run_id: runId });
  const { receipt } = run;
  if (output.form !== "jsonl") {
    output.result(receipt ?? run, () => (receipt ? receiptText(receipt, look) : run.state));
  }
  return exitOfRun(run);
}
