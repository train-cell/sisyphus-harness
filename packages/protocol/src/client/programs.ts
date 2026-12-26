/**
 * Starts programs through `trust.run_sandboxed` and nothing else. The kernel gives a clean environment, no network, no home and no keys,
 * ends every process of the program at its time limit, and answers only when none of them is left. The hooks of a run and the kit for
 * plugins start their programs here.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import type { ContractTypes } from "../contracts.generated.ts";
import { KernelClient } from "./client.ts";
import { commandText, ProgramError } from "./command.ts";
import type { MethodResults } from "./methods.ts";

export interface ProgramStart {
  readonly words: readonly string[];
  /** The text that the program reads from its standard input. */
  readonly input: string;
  readonly timeoutMs: number;
}

/** How a program ended. Nothing of it is left. */
export interface ProgramEnd {
  readonly end: MethodResults["trust.run_sandboxed"]["end"];
  readonly code: number | null;
  /** The standard output, or null when it is longer than an answer may be. */
  readonly output: string | null;
  readonly outputBytes: number;
  /** A stored secret stood in the output and was taken out, so the output is not what the program wrote. */
  readonly isRedacted: boolean;
  readonly durationMs: number;
}

/** A longer output is not read. */
export const MAX_OUTPUT_BYTES = 64 * 1024;
/** Beside the time of the program itself: the start of the sandbox, asking and killing, looking and storing. */
const AROUND_MS = 60_000;
const STOP_AGAIN_MS = 200;
/** Programs that run side by side. A connection answers one call after the other, so each of them has its own. */
const LANES = 4;

type ToolClass = ContractTypes["ToolClass"];
/** The classes of tools that may start a program (`class_may` in the kernel), the plainest first. */
const STARTERS: readonly ToolClass[] = ["shell", "test", "code", "search", "mcp"];

export interface ProgramRunnerOptions {
  readonly appHome: string;
  readonly run: Pick<ContractTypes["Run"], "run_id" | "lease_epoch" | "contract">;
  /** For everything but the programs themselves. It belongs to the caller. */
  readonly client: KernelClient;
}

/** One connection that starts programs, one after the other. */
interface Lane {
  readonly client: Promise<KernelClient>;
  last: Promise<unknown>;
  waiting: number;
}

/** The programs of one run. */
export class ProgramRunner {
  readonly #options: ProgramRunnerOptions;
  readonly #lanes: Lane[] = [];
  /** Programs that are being stopped. Until they have ended, every command of the run would be stopped with them. */
  readonly #ending = new Set<Promise<void>>();

  constructor(options: ProgramRunnerOptions) {
    this.#options = options;
  }

  close(): void {
    for (const { client } of this.#lanes.splice(0)) {
      client.then(
        (open) => open.close(),
        () => undefined, // intentionally ignored: a connection that never opened has nothing to close
      );
    }
  }

  /** Throws when the program could not be started, with the reason. After the signal it stops the program and waits for its end. */
  run(start: ProgramStart, signal: AbortSignal): Promise<ProgramEnd> {
    const lane = this.#lane();
    lane.waiting += 1;
    const mine = lane.last
      .then(async () => this.#start(await lane.client, start, signal))
      .finally(() => {
        lane.waiting -= 1;
      });
    lane.last = mine.catch(() => undefined); // intentionally ignored: `mine` reports it to its caller
    return mine;
  }

  /** A free one, a new one while there may be more, or the one with the fewest that wait. */
  #lane(): Lane {
    const best = this.#lanes.reduce<Lane | undefined>(
      (found, one) => (found === undefined || one.waiting < found.waiting ? one : found),
      undefined,
    );
    if (best !== undefined && (best.waiting === 0 || this.#lanes.length === LANES)) return best;
    const client = KernelClient.connect({ appHome: this.#options.appHome, as: "system" });
    const lane: Lane = { client, last: Promise.resolve(), waiting: 0 };
    this.#lanes.push(lane);
    client.catch(() => {
      // The next program tries again with a new connection. Whoever waits for this one hears of the failure.
      this.#lanes.splice(this.#lanes.indexOf(lane), 1);
    });
    return lane;
  }

  async #start(
    client: KernelClient,
    start: ProgramStart,
    signal: AbortSignal,
  ): Promise<ProgramEnd> {
    const { run_id, lease_epoch, contract } = this.#options.run;
    const toolClass = STARTERS.find((name) => contract.tool_classes.includes(name));
    if (toolClass === undefined) {
      const why = "the contract of this run has no class of tools that may start a program";
      throw new ProgramError("ERR_PROGRAM_CONTRACT", why);
    }
    const shell = commandText(start.words, start.input);
    await Promise.all(this.#ending);
    if (signal.aborted)
      throw new ProgramError("ERR_PROGRAM_STOPPED", "it was stopped before it began");
    const ended = new AbortController();
    const gone = Promise.withResolvers<void>();
    const stop = () => {
      this.#ending.add(gone.promise);
      void this.#stop(ended.signal);
    };
    signal.addEventListener("abort", stop, { once: true });
    try {
      const end = await client.call(
        "trust.run_sandboxed",
        {
          run_id,
          lease_epoch,
          request: { permission: "process_exec", tool_class: toolClass, command: { shell } },
          wall_ms: start.timeoutMs,
          command_id: randomUUID(),
        },
        { deadlineMs: start.timeoutMs + AROUND_MS },
      );
      const { stdout } = end;
      return {
        end: end.end,
        code: end.code,
        output: stdout.bytes > MAX_OUTPUT_BYTES ? null : await this.#read(client, stdout),
        outputBytes: stdout.bytes,
        isRedacted: stdout.is_redacted,
        durationMs: end.duration_ms,
      };
    } finally {
      ended.abort();
      this.#ending.delete(gone.promise);
      gone.resolve();
      signal.removeEventListener("abort", stop);
    }
  }

  async #read(
    client: KernelClient,
    { sha256, bytes }: { readonly sha256: string; readonly bytes: number },
  ): Promise<string> {
    if (bytes === 0) return "";
    const { project_id } = this.#options.run.contract.project;
    const blob = await client.call("store.get_blob", {
      sha256,
      project_id,
      offset: 0,
      length: bytes,
    });
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(blob.data_hex, "hex"));
    } catch {
      throw new ProgramError("ERR_PROGRAM_OUTPUT", "the answer is no UTF-8 text");
    }
  }

  /**
   * Ends the commands of the run, again and again until this one has ended: the first call may come before the kernel has started
   * it. The signal says that the run itself is to stop, so its other commands have to end as well.
   */
  async #stop(ended: AbortSignal): Promise<void> {
    while (!ended.aborted) {
      try {
        const { client, run } = this.#options;
        await client.call("trust.kill_sandbox", { run_id: run.run_id }, { deadlineMs: 5_000 });
      } catch {
        // intentionally ignored: the next round tries again, and the kernel ends the program at its time limit anyway
      }
      await pause(STOP_AGAIN_MS);
    }
  }
}
