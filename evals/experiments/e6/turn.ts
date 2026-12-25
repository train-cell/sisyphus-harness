/**
 * The turn of a command that measures a model. Only one does it at a time on a computer, whoever starts it, and the others are told to try
 * again. The program that started the critic would take its first no for the last one.
 */
import { performance } from "node:perf_hooks";
import { setTimeout as sleep } from "node:timers/promises";
import { anotherWorks } from "../../../packages/cli/src/bench/hardware/workshop.ts";
import type { Output } from "../lib/product.ts";

/** The words of the command itself. Every other reason to refuse stays one after a pause. */
const TAKEN = anotherWorks().message;

export interface Turn {
  /** By `performance.now()`. From then on a no is the answer. */
  readonly until: number;
  readonly pauseMs: number;
  readonly signal: AbortSignal;
  /** Hears once that somebody waits. */
  readonly say: (text: string) => void;
}

export async function inItsTurn(
  ask: () => Promise<Output>,
  { until, pauseMs, signal, say }: Turn,
): Promise<Output> {
  let isFirst = true;
  for (;;) {
    const said = await ask();
    if (said.exit === 0 || !said.notes.includes(TAKEN) || performance.now() >= until) return said;
    if (isFirst) say("waits, because another measurement of this computer works");
    isFirst = false;
    // Two that begin at the same moment both step back, so the pauses are not the same.
    await sleep(pauseMs * (1 + Math.random()), undefined, { signal });
  }
}
