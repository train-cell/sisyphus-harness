/**
 * What the crew needs from the program around it: somebody who begins a run for a part and works on it until its end, and somebody who
 * runs a check. The crew itself knows neither the kernel nor a model.
 */
import type { Tool } from "@harness/tools";

/** One run below the run that leads the task. */
export interface Errand {
  readonly run_id: string;
  /** What it is, in one line for people. */
  readonly title: string;
  readonly goal: string;
  /** What it may change. Nothing when it is empty. */
  readonly scope: readonly string[];
  /** Commands that have to pass at its end. */
  readonly done: readonly string[];
  /** Where it works. */
  readonly folder: string;
  /** The conversation that it goes on with, or null for a new one. */
  readonly session_id: string | null;
  /** Tools beside the usual ones. */
  readonly tools: readonly Tool[];
}

export interface Ended {
  readonly outcome:
    | "done"
    | "failed"
    /** A limit that everybody shares is reached, or somebody has stopped the task. Nobody begins anything more. */
    | "over"
    /** Something that it began has an end that nobody knows. */
    | "uncertain";
  /** Why it is not done. For `over` it is a state reason of the record. */
  readonly why: string | null;
  readonly answer: string;
}

export interface Listening {
  /** The kernel has the run. It is waited for: nothing happens in the run before this is written down. */
  began(owner: { readonly lease_epoch: number; readonly session_id: string }): Promise<void>;
  /** The model has answered for the first time. */
  answered(): void;
}

export interface Hands {
  newRunId(): string;
  work(errand: Errand, listening: Listening, signal: AbortSignal): Promise<Ended>;
  /** Goes on with a run whose worker is lost, or says how it has ended. Null when there never was such a run. */
  goOn(errand: Errand, listening: Listening, signal: AbortSignal): Promise<Ended | null>;
}

/** Tries work that is in the stage. The answer is what is wrong with it, or null. */
export type Judge = (done: readonly string[], signal: AbortSignal) => Promise<string | null>;

/** Nobody goes on with the task. The reason is a state reason of the record. */
export class CrewOver extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(`the task is over: ${reason}`);
    this.name = "CrewOver";
    this.reason = reason;
  }
}
