/**
 * What the local API gets from the program around it (plan H9, §6.2). The API knows neither how a run begins nor who may choose a model, so a
 * run of a program is the same run as one that a person begins at the terminal, with the same limits, rights and questions.
 */
import type { Run } from "./follow.ts";

export interface ApiModel {
  readonly id: string;
  /** Since when it is set up here, in seconds since 1970. */
  readonly created: number;
}

export interface TaskWish {
  readonly goal: string;
  /** One of `models`, or null: the harness chooses. */
  readonly model: string | null;
  /** Only these of `tools`, or null: all that the mode allows. */
  readonly tools: readonly string[] | null;
}

export interface ApiPorts {
  /** The models that are set up. */
  readonly models: () => Promise<readonly ApiModel[]>;
  /** The names of the tools that a request may choose among. */
  readonly tools: readonly string[];
  /**
   * Begins a run that works on its own. When the signal ends first, no run is left. What the wish lacks or the owner does not allow is an
   * `ApiError`.
   */
  readonly begin: (
    wish: TaskWish,
    signal: AbortSignal,
  ) => Promise<{ readonly run_id: string; readonly session_id: string }>;
  /** The run in which another model took over the task of one that has failed, or null. */
  readonly next: (run: Run) => Promise<string | null>;
  /** How the program is called in a terminal, for the sentences that name a command. */
  readonly command: string;
}
