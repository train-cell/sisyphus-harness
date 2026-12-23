/** A command and what it gets. */
import type { CommandShape, Given } from "./arguments.ts";
import type { ExitCode } from "./exit.ts";
import type { Io } from "./io.ts";
import type { KernelDoor } from "./kernel.ts";
import type { Output } from "./output.ts";
import type { Look } from "./show/look.ts";

export interface Invocation {
  readonly given: Given;
  readonly io: Io;
  readonly output: Output;
  readonly kernel: KernelDoor;
  /** Colors and widths of this terminal. */
  readonly look: Look;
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
