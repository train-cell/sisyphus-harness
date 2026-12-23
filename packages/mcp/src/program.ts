/**
 * A server that runs as a program here, and the proof of its end (plan H4: "Track protocol cancellation and actual process
 * exit separately"). It gets a process group of its own. It has ended when nobody is left in that group, and only the
 * system says so.
 *
 * A signal goes to the group only while it is certainly the one that was started here. As long as its first program lives,
 * the number is its own. From the moment in which that one ends the group is looked at without a pause until it is empty:
 * the system gives the number to nobody else while one of them lives. Before a kill at that point every program of the
 * group must also be younger than the server. Later nothing is sent any more.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { type McpPipe, type McpPipeHandlers, PipeTransport } from "@earendil-works/pi-mcp";
import { ToolError } from "@harness/tools";
import { wordsOf } from "./errors.ts";

/** After its input was closed, a server ends by itself in this time, or it is told to. */
const BY_ITSELF_MS = 500;
/** What it wrote before its end still comes in. */
const DRAIN_MS = 200;
const LOOK_MS = 20;
/** After the kill. Something that the system itself holds can stay longer, and then nobody claims that it has ended. */
const AFTER_KILL_MS = 2_000;
/** `ps` counts whole seconds. */
const CLOCK_SLACK_S = 2;

export interface ProgramOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly folder: string;
  /** All of it. Nothing of this program's own environment is added. */
  readonly env: Readonly<Record<string, string>>;
  readonly maxMessageBytes: number;
  /** After it was told to end, until it is killed. */
  readonly stopMs: number;
}

export interface ProgramEnd {
  /** Nobody of the group is left. */
  readonly ended: boolean;
  /** Somebody had to be killed. */
  readonly killed: boolean;
}

/** Servers whose first program lives. When this program ends, they are not left alone. */
const living = new Set<ChildProcess>();
process.once("exit", () => {
  for (const child of living) tell(child, "SIGKILL");
});

export class ServerProgram {
  readonly transport: PipeTransport;
  readonly #options: ProgramOptions;
  readonly #ended = Promise.withResolvers<ProgramEnd>();
  #killed = false;

  constructor(options: ProgramOptions) {
    this.#options = options;
    this.transport = new PipeTransport({
      open: (handlers) => this.#open(handlers),
      maxMessageBytes: options.maxMessageBytes,
      closeTimeoutMs: BY_ITSELF_MS,
    });
  }

  /** The last words of the server on its other stream, for a person who looks for the cause. */
  get stderr(): string {
    return this.transport.stderr;
  }

  /** Settled when the server has ended, by itself or because it was stopped. */
  get ended(): Promise<ProgramEnd> {
    return this.#ended.promise;
  }

  /** Closes its input, then tells it to end, then kills it. Says what is certain about its end. */
  async stop(): Promise<ProgramEnd> {
    await this.transport.close();
    return this.ended;
  }

  async #open(handlers: McpPipeHandlers): Promise<McpPipe> {
    const { command, args, folder, env, stopMs } = this.#options;
    const child = spawn(command, args, {
      cwd: folder,
      env,
      stdio: ["pipe", "pipe", "pipe"],
      detached: true,
    });
    try {
      await once(child, "spawn");
    } catch (error) {
      this.#ended.resolve({ ended: true, killed: false });
      throw new ToolError("ERR_MCP_START", `the server did not start: ${wordsOf(error)}`, "none");
    }
    const { pid, stdin, stdout, stderr } = child;
    living.add(child);
    const closed = once(child, "close");
    const exit = new Promise<void>((done) => {
      child.once("exit", () => {
        living.delete(child);
        // The one moment in which the number of the group is known to be ours without its first program.
        if (pid !== undefined) this.#ended.resolve(this.#clear(pid));
        done();
      });
    });
    child.on("error", () => undefined); // intentionally ignored: a signal that did not arrive shows in the look at the group
    stdin.on("error", () => undefined); // intentionally ignored: a server that is gone shows in its end
    stdout.on("data", handlers.onStdout);
    stderr.on("data", handlers.onStderr);
    return {
      write: (data) => void stdin.write(data),
      closeStdin: () => void stdin.end(),
      close: () => {
        tell(child, "SIGTERM");
        void pause(stopMs, undefined, { ref: false }).then(() => {
          if (tell(child, "SIGKILL")) this.#killed = true;
        });
      },
      exited: exit.then(async () => {
        await Promise.race([closed, pause(DRAIN_MS)]);
        // Somebody who left the group could hold these pipes for ever.
        stdout.destroy();
        stderr.destroy();
      }),
    };
  }

  /** Whoever the server has left behind ends too. */
  async #clear(group: number): Promise<ProgramEnd> {
    if (!send(group, 0)) return { ended: true, killed: this.#killed };
    send(group, "SIGTERM");
    if (await isGoneWithin(group, this.#options.stopMs))
      return { ended: true, killed: this.#killed };
    if (await isYoungerThan(group, this.#began)) send(group, "SIGKILL");
    return { ended: await isGoneWithin(group, AFTER_KILL_MS), killed: true };
  }

  readonly #began = performance.now();
}

/** A signal to the whole group, but only while its first program lives. */
function tell(child: ChildProcess, name: NodeJS.Signals): boolean {
  const isAlive = child.exitCode === null && child.signalCode === null;
  return isAlive && child.pid !== undefined && send(child.pid, name);
}

/** False when the group has nobody any more. The signal 0 only asks. */
function send(group: number, name: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-group, name);
    return true;
  } catch (error) {
    // Somebody is there whom we may not signal: one that has ended and was not taken yet, or a stranger.
    return (error as { code?: unknown }).code !== "ESRCH";
  }
}

async function isGoneWithin(group: number, ms: number): Promise<boolean> {
  const until = performance.now() + ms;
  while (send(group, 0)) {
    if (performance.now() > until) return false;
    await pause(LOOK_MS);
  }
  return true;
}

async function isYoungerThan(group: number, began: number): Promise<boolean> {
  const age = (performance.now() - began) / 1_000 + CLOCK_SLACK_S;
  try {
    const { stdout } = await promisify(execFile)("/bin/ps", ["-A", "-o", "pgid=,etime="], {
      env: { LC_ALL: "C" },
      maxBuffer: 8 << 20,
    });
    const ages = stdout.split("\n").flatMap((line) => {
      const [id, time] = line.trim().split(/\s+/);
      return Number(id) === group && time !== undefined ? [secondsOf(time)] : [];
    });
    return ages.length > 0 && ages.every((seconds) => seconds <= age);
  } catch {
    // intentionally ignored: without a list nobody is certain, and then nothing is killed
    return false;
  }
}

/** `[[days-]hours:]minutes:seconds` */
export function secondsOf(time: string): number {
  const [clock = "", days = "0"] = time.split("-").reverse();
  const seconds = clock.split(":").reduce((sum, part) => sum * 60 + Number(part), 0);
  return Number(days) * 86_400 + seconds;
}
