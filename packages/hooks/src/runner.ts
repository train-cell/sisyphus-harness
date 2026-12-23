/**
 * Starts hooks through `trust.run_sandboxed` and nothing else (plan H5: "isolated workers supervised by harness-trust"). The
 * kernel gives a clean environment, no network, no home and no keys, ends every process of the hook at its time limit, and
 * answers only when none of them is left.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { type ContractTypes, KernelClient, type MethodResults } from "@harness/protocol";
import type { RunGrant } from "@harness/runtime";
import { HookError } from "./errors.ts";
import { commandText } from "./program.ts";

export interface HookStart {
  readonly words: readonly string[];
  /** One JSON text, which the hook reads from its standard input. */
  readonly input: string;
  readonly timeoutMs: number;
}

/** How a hook ended. Nothing of it is left. */
export interface HookEnd {
  readonly end: MethodResults["trust.run_sandboxed"]["end"];
  readonly code: number | null;
  /** The standard output, or null when it is longer than an answer may be. */
  readonly output: string | null;
  readonly outputBytes: number;
  /** A stored secret stood in the output and was taken out, so the output is not what the hook wrote. */
  readonly isRedacted: boolean;
  readonly durationMs: number;
}

export interface HookRunner {
  /** Throws when the hook could not be started, with the reason. After the signal it stops the hook and waits for its end. */
  run(start: HookStart, signal: AbortSignal): Promise<HookEnd>;
}

/** An answer with changed arguments is as long as a request at most. */
export const MAX_OUTPUT_BYTES = 64 * 1024;
/** Beside the time of the hook itself: the start of the sandbox, asking and killing, looking and storing. */
const AROUND_MS = 60_000;
const STOP_AGAIN_MS = 200;
/** Hooks of calls that run side by side. A connection answers one call after the other, so each of them has its own. */
const LANES = 4;

type ToolClass = ContractTypes["ToolClass"];
/** The classes of tools that may start a program (`class_may` in the kernel), the plainest first. */
const STARTERS: readonly ToolClass[] = ["shell", "test", "code", "search", "mcp"];

export interface KernelRunnerOptions {
  readonly appHome: string;
  readonly run: RunGrant["run"];
  /** For everything but the hooks themselves. It belongs to the caller. */
  readonly client: KernelClient;
}

/** One connection that starts hooks, one after the other. */
interface Lane {
  readonly client: Promise<KernelClient>;
  last: Promise<unknown>;
  waiting: number;
}

export class KernelHookRunner implements HookRunner {
  readonly #options: KernelRunnerOptions;
  readonly #lanes: Lane[] = [];
  /** Hooks that are being stopped. Until they have ended, every command of the run would be stopped with them. */
  readonly #ending = new Set<Promise<void>>();

  constructor(options: KernelRunnerOptions) {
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

  run(start: HookStart, signal: AbortSignal): Promise<HookEnd> {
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
      // The next hook tries again with a new connection. Whoever waits for this one hears of the failure.
      this.#lanes.splice(this.#lanes.indexOf(lane), 1);
    });
    return lane;
  }

  async #start(client: KernelClient, start: HookStart, signal: AbortSignal): Promise<HookEnd> {
    const { run_id, lease_epoch, contract } = this.#options.run;
    const toolClass = STARTERS.find((name) => contract.tool_classes.includes(name));
    if (toolClass === undefined) {
      const text = "the contract of this run has no class of tools that may start a program";
      throw new HookError("ERR_HOOK_CONTRACT", `${text}, so no hook can run in it`);
    }
    const shell = commandText(start.words, start.input);
    await Promise.all(this.#ending);
    if (signal.aborted) throw new HookError("ERR_HOOK_STOPPED", "it was stopped before it began");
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
      throw new HookError("ERR_HOOK_ANSWER", "the answer is no UTF-8 text");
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
        // intentionally ignored: the next round tries again, and the kernel ends the hook at its time limit anyway
      }
      await pause(STOP_AGAIN_MS);
    }
  }
}
