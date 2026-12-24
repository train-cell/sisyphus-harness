/**
 * What the crew needs from the program around it: somebody who begins a run for a part and works on it until its end, and somebody who
 * runs a check. The crew itself knows neither the kernel nor a model.
 */
import type { TaskOver } from "@harness/runtime";
import type { Tool } from "@harness/tools";
import type { ExternalName } from "../external/workers.ts";

/** Which model a run gets. The surface knows the models, and this says only what for. */
export type Role =
  /** Plans, splits and reviews: the strongest model that the task may ask. */
  | "planner"
  /** Does the work, with the model that was chosen for the task. */
  | "worker";

/** One run below the run that leads the task. */
export interface Errand {
  readonly run_id: string;
  readonly role: Role;
  /** What it is, in one line for people. */
  readonly title: string;
  readonly goal: string;
  /** What it may change. Nothing when it is empty. */
  readonly scope: readonly string[];
  /** Commands that have to pass at its end. */
  readonly done: readonly string[];
  /** Where it works. */
  readonly folder: string;
  /** The conversation that it goes on with at its end, or null for a new one. */
  readonly session_id: string | null;
  /** A new conversation begins with everything that was said before this task. Without it the run knows its goal only. */
  readonly knowsTalk?: boolean;
  /** Tools beside the usual ones. */
  readonly tools: readonly Tool[];
  /** The program of somebody else that is to do it. */
  readonly by?: ExternalName;
}

export interface Ended {
  readonly outcome:
    | "done"
    | "failed"
    /** The whole task was stopped around it, for example by the end of the program. It has done nothing wrong, and somebody goes on with it. */
    | "stopped"
    /** Something that it began has an end that nobody knows. */
    | "uncertain";
  /** Why it is not done. */
  readonly why: string | null;
  readonly answer: string;
  /** The conversation in which it has worked. */
  readonly session_id: string | null;
  /**
   * Set when nobody begins anything more, because a limit that everybody shares is reached or somebody has stopped the task: how the task
   * ends then.
   */
  readonly over?: TaskOver;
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
