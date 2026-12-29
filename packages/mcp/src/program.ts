/**
 * A server that runs as a program here, and the proof of its end (plan H4: "Track protocol cancellation and actual process
 * exit separately"). It gets a process group of its own. It has ended when nobody is left in that group, and only the
 * system says so.
 *
 * A signal goes to the group only while it is certainly the one that was started here, because a busy computer gives the
 * number of a program to somebody else within minutes. As long as its first program lives, the number is its own. When that
 * one ends, whoever is left is told to end in the same moment. A kill comes later, so it needs a proof: one program that has
 * been there since that moment. The number of a group is not free while one of its programs lives. Later nothing is sent.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { type McpPipe, type McpPipeHandlers, PipeTransport } from "@earendil-works/pi-mcp";
import { ToolError } from "@harness/tools";
import { wordsOf } from "./errors.ts";
import { lineMeter, logMeter, type Meter } from "./rate.ts";

/** After its input was closed, a server ends by itself in this time, or it is told to. */
export const BY_ITSELF_MS = 500;
/** What it wrote before its end still comes in. */
const DRAIN_MS = 200;
const LOOK_MS = 20;
/** After the kill. Something that the system itself holds can stay longer, and then nobody claims that it has ended. */
const AFTER_KILL_MS = 2_000;

export interface ProgramOptions {
  readonly command: string;
  readonly args: readonly string[];
  readonly folder: string;
  /** All of it. Nothing of this program's own environment is added. */
  readonly env: Readonly<Record<string, string>>;
  readonly maxMessageBytes: number;
  /** After it was told to end, until it is killed. */
  readonly stopMs: number;
  /** Hears why when the program writes without end. Whoever started it ends it. */
  readonly onFlood?: (why: string) => void;
}

/** A program, whoever has started it. */
export interface Program {
  readonly transport: PipeTransport;
  /** The last words of the server on its other stream, for a person who looks for the cause. */
  readonly stderr: string;
  /** Settled when the server has ended, by itself or because it was stopped. */
  readonly ended: Promise<ProgramEnd>;
  /** Closes its input, then ends it. Says what is certain about its end. */
  stop(): Promise<ProgramEnd>;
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

export class ServerProgram implements Program {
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
    const all = this.transport.close().then(() => this.ended);
    // What the system itself holds does not even end when it is killed, and nobody waits for that.
    const most = BY_ITSELF_MS + 2 * this.#options.stopMs + 2 * AFTER_KILL_MS;
    const late = pause(most, { ended: false, killed: true }, { ref: false });
    return Promise.race([all, late]);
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
    const { onFlood } = this.#options;
    stdout.on("data", metered(lineMeter(), handlers.onStdout, onFlood));
    stderr.on("data", metered(logMeter(), handlers.onStderr, onFlood));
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
    if (!send(group, "SIGTERM")) return { ended: true, killed: this.#killed };
    const left = await membersOf(group);
    if (await isGoneWithin(group, this.#options.stopMs))
      return { ended: true, killed: this.#killed };
    const now = await membersOf(group);
    if (isStillOurs(group, left, now)) {
      this.#killed = true;
      send(group, "SIGKILL");
    }
    return { ended: await isGoneWithin(group, AFTER_KILL_MS), killed: this.#killed };
  }
}

/** Passes on what comes. After too much of it nothing is read any more, because the program is being ended. */
export function metered(
  meter: Meter,
  take: (piece: Buffer) => void,
  onFlood: ProgramOptions["onFlood"],
): (piece: Buffer) => void {
  let isOver = false;
  return (piece) => {
    if (isOver) return;
    const why = meter(piece);
    if (why === null) return take(piece);
    isOver = true;
    onFlood?.(why);
  };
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

/**
 * The proof before a kill, from two lists of the group: somebody is in both. The first program of ours had the number of the
 * group and has ended, so whoever has that number now is a stranger, and then the group is theirs.
 */
export function isStillOurs(
  group: number,
  left: readonly string[],
  now: readonly string[],
): boolean {
  const isTaken = [...left, ...now].some((program) => program.startsWith(`${group} ${group} `));
  return !isTaken && now.some((program) => left.includes(program));
}

/** The programs of a group, each with the time of its start, so that a number that was used again is another text. */
async function membersOf(group: number): Promise<string[]> {
  try {
    const { stdout } = await promisify(execFile)("/bin/ps", ["-A", "-o", "pgid=,pid=,lstart="], {
      env: { LC_ALL: "C" },
      maxBuffer: 8 << 20,
    });
    const lines = stdout.split("\n").map((line) => line.trim().replace(/\s+/g, " "));
    return lines.filter((line) => line.startsWith(`${group} `));
  } catch {
    // intentionally ignored: without a list nothing is certain, and then nobody is killed
    return [];
  }
}
