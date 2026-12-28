/** `watch RUN`: follows a run that somebody else works on (plan H12). Leaving it changes nothing for the run. */
import { setTimeout as sleep } from "node:timers/promises";
import { BRAND, type ContractTypes } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted } from "../errors.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { findRun, shortId, takenOver } from "../runs.ts";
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
    const followed = new AbortController();
    const saying = sayUnbegun(invocation, at, AbortSignal.any([signal, followed.signal]));
    try {
      for await (const event of system.follow(at, after, { signal })) lines.show(event);
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      followed.abort();
      await saying;
    }
    lines.endText();
    if (output.closed.signal.aborted) return EXIT.success;
    if (signal.aborted)
      throw new Interrupted(`the run goes on. Come back with: ${BRAND.command} watch ${at}`);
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

/** On a computer with much to do a program needs some seconds before its first step. */
const BEGINS_MS = 10_000;

/**
 * The program of a run can be killed before its first step. Nothing would ever come then, and nobody else says so: the kernel keeps the run for
 * whoever goes on with it.
 */
async function sayUnbegun(
  { output, kernel, look }: Invocation,
  run_id: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    await sleep(BEGINS_MS, undefined, { signal });
    const { state } = await (await kernel.system()).call("run.get", { run_id });
    if (state !== "accepted" || signal.aborted) return;
    const [id, own] = [shortId({ run_id }), BRAND.command];
    output.note(
      look.warn(
        `? nobody has begun this run yet. If its program is gone, go on with it: ${own} resume ${id}. Or end it: ${own} cancel ${id}`,
      ),
    );
  } catch {
    // intentionally ignored: the run is followed no more, or the kernel is away, and whoever follows it hears that
  }
}
