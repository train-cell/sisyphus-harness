/**
 * A server that gets a stored key of the person in its environment (D213). The kernel has asked the person, starts the program and holds its pipes.
 * This process has what it says and never the key, and it is the kernel that knows when the program has ended.
 */
import { setTimeout as pause } from "node:timers/promises";
import { type McpPipe, type McpPipeHandlers, PipeTransport } from "@earendil-works/pi-mcp";
import type { KernelLine } from "@harness/tools";
import { wordsOf } from "./errors.ts";
import {
  BY_ITSELF_MS,
  metered,
  type Program,
  type ProgramEnd,
  type ProgramOptions,
} from "./program.ts";
import { lineMeter } from "./rate.ts";
import type { ProgramSettings } from "./settings.ts";

/** The programs that the kernel starts and holds for a run. */
export interface HeldPrograms {
  /** Throws when a key is not stored, before anybody is asked. */
  check(settings: ProgramSettings): Promise<void>;
  /** Starts it with the yes of the person, which counts once. */
  start(settings: ProgramSettings, approvalId: string): Promise<KernelLine>;
}

/** The kernel tells it to end, waits two seconds, kills it, and looks whether anybody is left. */
const END_MS = 10_000;

export class HeldProgram implements Program {
  readonly transport: PipeTransport;
  readonly #start: () => Promise<KernelLine>;
  readonly #onFlood: ProgramOptions["onFlood"];
  readonly #ended = Promise.withResolvers<ProgramEnd>();
  #wasEnded = false;

  constructor(
    start: () => Promise<KernelLine>,
    { maxMessageBytes, onFlood }: Pick<ProgramOptions, "maxMessageBytes" | "onFlood">,
  ) {
    this.#start = start;
    this.#onFlood = onFlood;
    this.transport = new PipeTransport({
      open: (handlers) => this.#open(handlers),
      maxMessageBytes,
      closeTimeoutMs: BY_ITSELF_MS,
    });
  }

  get stderr(): string {
    return this.transport.stderr;
  }

  get ended(): Promise<ProgramEnd> {
    return this.#ended.promise;
  }

  stop(): Promise<ProgramEnd> {
    const all = this.transport.close().then(() => this.ended);
    return Promise.race([all, pause(END_MS, { ended: false, killed: true }, { ref: false })]);
  }

  async #open(handlers: McpPipeHandlers): Promise<McpPipe> {
    let line: KernelLine;
    try {
      line = await this.#start();
    } catch (error) {
      this.#ended.resolve({ ended: true, killed: false });
      throw error;
    }
    const exited = this.#listen(line, handlers);
    // One piece after the other: what is written must not overtake what was written before.
    let last: Promise<void> = Promise.resolve();
    const next = (act: () => Promise<void>) => {
      last = last.then(act).catch(() => undefined); // intentionally ignored: a program that takes nothing more shows in its end
    };
    return {
      write: (data) => next(() => line.send(Buffer.from(data))),
      closeStdin: () => next(() => line.close()),
      close: () => {
        this.#wasEnded = true;
        // It does not wait for what was still to be written.
        void line.close().catch(() => undefined); // intentionally ignored: as above
      },
      exited,
    };
  }

  async #listen(line: KernelLine, { onStdout, onStderr }: McpPipeHandlers): Promise<void> {
    const take = metered(lineMeter(), onStdout, this.#onFlood);
    try {
      for (;;) {
        const { bytes, why } = await line.receive();
        if (bytes.length > 0) take(bytes);
        if (why === null) continue;
        onStderr(Buffer.from(why));
        this.#ended.resolve({ ended: true, killed: this.#wasEnded });
        return;
      }
    } catch (error) {
      // The kernel gives no answer about it, or has refused to go on with it. Then it ends it, and nobody here has seen that.
      line.drop();
      onStderr(Buffer.from(wordsOf(error)));
      this.#ended.resolve({ ended: false, killed: true });
    }
  }
}
