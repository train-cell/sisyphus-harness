/** A command and what it gets. */
import type { CommandShape, Given } from "./arguments.ts";
import type { ExitCode } from "./exit.ts";
import type { Io } from "./io.ts";
import type { KernelDoor } from "./kernel.ts";
import type { Output } from "./output.ts";
import type { Look } from "./show/look.ts";
import type { Caps } from "./work/budget.ts";
import type { LimitWaits } from "./work/limit-wait.ts";

export interface Invocation {
  readonly given: Given;
  readonly io: Io;
  readonly output: Output;
  readonly kernel: KernelDoor;
  /** Colors and widths of this terminal. */
  readonly look: Look;
  /** IDs that a surface of this program gives a run. Only the program sets them: no word of a person reads into them. */
  readonly assigned?: Assigned;
}

/** The ID of the run that a surface begins, and the conversation that it goes on with. */
export interface Assigned {
  readonly run_id?: string;
  readonly session_id?: string;
  /** Of a batch, whose tasks share one budget and one time to wait: what this one may use. */
  readonly caps?: Caps;
  readonly waits?: LimitWaits;
  /** Whoever begins the run shows no question of its model to anybody. */
  readonly asksNobody?: true;
  /** Of `--plan-with`: one model makes the plan, and the usual one of the conversation does the work with words that are ours. */
  readonly step?: "plan" | "work";
}

export interface Command extends CommandShape {
  /** One line for the list of commands. */
  readonly summary: string;
  /** Only this program itself calls it. It is in no list. */
  readonly isHidden?: boolean;
  /** Lines for `--help`: options and examples. */
  readonly help: string;
  run(invocation: Invocation): Promise<ExitCode>;
}
