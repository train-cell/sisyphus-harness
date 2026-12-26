/**
 * Workers that die. Each one is a real program that ends with SIGKILL at one of its writes into the record of the kernel, at every one of
 * them once. The kernel gives the run to a second worker, in the program of the test.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import type { KernelClient } from "@harness/protocol";
import type { RunGrant } from "../../src/kernel/kernel-store.ts";
import type { History } from "../../src/loop/ports.ts";
import type { RunSettings } from "../../src/loop/settings.ts";
import { eventsOf, takeOver } from "./kernel-run.ts";
import { type Replay, replay, type TestDialect } from "./replay.ts";
import { Place, type PlaceOptions, type RunEvent } from "./task.ts";
import type { Extra } from "./worker-extras.ts";
import type { Fits, WorkerEnd, WorkerOrder } from "./worker-program.ts";

const PROGRAM = fileURLToPath(new URL("./worker-program.ts", import.meta.url));
/** So many workers at once. Each waits most of its time for the kernel, which waits five seconds for a sign of life. */
const AT_ONCE = 8;

const programs = new Set<ChildProcess>();

export interface Worker {
  readonly program: ChildProcess;
  /** The signal that ended it, or what it printed at its own end. */
  readonly end: Promise<{ readonly signal: string | null; readonly said: string }>;
}

export function startWorker(order: WorkerOrder): Worker {
  const program = spawn(process.execPath, [PROGRAM], { stdio: ["pipe", "pipe", "inherit"] });
  programs.add(program);
  const exit = new Promise<string | null>((done) =>
    program.once("exit", (_code, signal) => done(signal)),
  );
  const said = text(program.stdout);
  const end = Promise.all([exit, said]).then(([signal, words]) => {
    programs.delete(program);
    return { signal, said: words };
  });
  program.stdin.end(JSON.stringify(order));
  return { program, end };
}

/** For `afterAll`: a test that failed may have left one that holds still. */
export function killWorkers(): void {
  for (const program of programs) program.kill("SIGKILL");
}

export interface Work extends PlaceOptions {
  readonly dialect?: TestDialect;
  readonly turns: () => unknown[];
  readonly extra?: Extra;
  readonly history?: History;
  readonly settings?: Partial<RunSettings>;
  readonly repairs?: number;
  readonly leads?: boolean;
}

export interface Death {
  /** For the message of a test that fails. */
  readonly where: string;
  /** The model of the dead worker, with what it was asked. */
  readonly first: Replay["server"];
  /** The record right after its death. */
  readonly events: readonly RunEvent[];
  /** The place of the second worker. */
  readonly at: Place;
  /** What the dead worker held. */
  readonly grant: RunGrant;
  /** The system connection of the test, for the record of the run after the death. */
  readonly system: KernelClient;
}

type Moment = Pick<WorkerOrder, "diesAt" | "diesAfter">;

async function begin(work: Work, moment: Moment = {}) {
  const { dialect = "openai", turns, extra = "nothing", history, settings, repairs, leads } = work;
  const { home, grant } = await Place.submit(work);
  const { server } = await replay(dialect, turns());
  const { end } = startWorker({
    ...{ appHome: home.home, grant, dialect, modelUrl: server.url, extra },
    ...(history === undefined ? {} : { history }),
    ...(settings === undefined ? {} : { settings }),
    ...(repairs === undefined ? {} : { repairs }),
    ...(leads === undefined ? {} : { leads }),
    ...moment,
  });
  return { home, grant, server, ...(await end) };
}

async function die(work: Work, moment: Moment, where: string): Promise<Death> {
  const { home, grant, server, signal } = await begin(work, moment);
  if (signal !== "SIGKILL") throw new Error(`${where}: the worker did not die`);
  const { run_id } = grant.run;
  const events = await eventsOf(home.system, run_id);
  const at = await Place.hold(home, await takeOver(home.system, run_id));
  return { where, first: server, events, at, grant, system: home.system };
}

/** One worker that dies right after the first event with these words in it. */
export const dieAfter = (work: Work, diesAfter: Fits): Promise<Death> =>
  die(work, { diesAfter }, `death after ${JSON.stringify(diesAfter)}`);

/** Calls `judge` for a death right before or right after every write. Gives the number of deaths. */
export async function eachDeath(
  work: Work,
  when: "before" | "after",
  judge: (death: Death) => Promise<void>,
): Promise<number> {
  const whole = await begin(work);
  if (whole.signal !== null || whole.said === "") throw new Error("the worker did not end its run");
  const { writes } = JSON.parse(whole.said) as WorkerEnd;
  // After the last write nothing is left to do for anybody.
  const deaths = when === "after" ? writes - 1 : writes;
  let next = 0;
  const one = async () => {
    for (let write = next++; write < deaths; write = next++) {
      const where = `death ${when} write ${write}`;
      const death = await die(work, { diesAt: { write, when } }, where);
      await judge(death);
      await death.at.close();
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, one));
  return deaths;
}
