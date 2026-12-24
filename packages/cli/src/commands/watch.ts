/** `watch RUN`: follows a run that somebody else works on (plan H12). Leaving it changes nothing for the run. */
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { findRun, followerOf } from "../runs.ts";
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

type Run = ContractTypes["Run"];

/** The next run begins a moment after the first one has ended, and only when there was somebody else to ask. */
async function takenOver(system: Pick<KernelClient, "call">, run: Run): Promise<string | null> {
  if (run.receipt?.terminal_state !== "failed") return null;
  const { items } = await system.call("route.list", { run_id: run.run_id });
  const hadChoice = items.some(({ decision }) => decision.eligible.length > 1);
  const isJustOver = Date.now() - Date.parse(run.receipt.finished_utc) < WAIT_MS;
  for (let left = hadChoice && isJustOver ? WAIT_MS : 0; ; left -= STEP_MS) {
    const next = await followerOf(system, run);
    if (next !== null || left <= 0) return next;
    await sleep(STEP_MS);
  }
}

const WAIT_MS = 3_000;
const STEP_MS = 250;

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
  const signal = AbortSignal.any([io.interrupted, output.closed.signal]);
  let after = numberOf(given, "after") ?? 0;
  let run: Run;
  for (let at = runId; ; after = 0) {
    const lines = new EventLines(output, look);
    try {
      for await (const event of system.follow(at, after, { signal })) lines.show(event);
    } catch (error) {
      if (!signal.aborted) throw error;
    }
    lines.endText();
    if (signal.aborted) {
      output.note(`the run goes on. Come back with: watch ${at}`);
      return output.closed.signal.aborted ? EXIT.success : EXIT.interrupted;
    }
    run = await system.call("run.get", { run_id: at });
    // When another model took the task over, the task has not ended.
    const next = await takenOver(system, run);
    if (next === null) break;
    if (run.receipt !== undefined) output.text(receiptText(run.receipt, look));
    at = next;
  }
  const { receipt } = run;
  if (output.form !== "jsonl") {
    output.result(receipt ?? run, () => (receipt ? receiptText(receipt, look) : run.state));
  }
  return exitOfRun(run);
}
