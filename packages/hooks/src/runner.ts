/**
 * Starts hooks through `trust.run_sandboxed` and nothing else (plan H5: "isolated workers supervised by harness-trust"). The starter is the
 * one of the kernel client. A reason why it could not start a hook gets the words and the codes of this package here.
 */
import {
  type ProgramEnd,
  ProgramRunner,
  type ProgramRunnerOptions,
  type ProgramStart,
} from "@harness/protocol";
import { hookErrorOf } from "./errors.ts";

/** The input is one JSON text. */
export type HookStart = ProgramStart;
export type HookEnd = ProgramEnd;

export interface HookRunner {
  /** Throws when the hook could not be started, with the reason. After the signal it stops the hook and waits for its end. */
  run(start: HookStart, signal: AbortSignal): Promise<HookEnd>;
}

export class KernelHookRunner implements HookRunner {
  readonly #programs: ProgramRunner;

  constructor(options: ProgramRunnerOptions) {
    this.#programs = new ProgramRunner(options);
  }

  async run(start: HookStart, signal: AbortSignal): Promise<HookEnd> {
    try {
      return await this.#programs.run(start, signal);
    } catch (error) {
      throw hookErrorOf(error);
    }
  }

  close(): void {
    this.#programs.close();
  }
}
