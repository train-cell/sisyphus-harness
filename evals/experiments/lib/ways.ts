/** The ways in which an arm gets a task done: the program alone, the program with the task in parts, or a question to the memory. */
import { cpSync } from "node:fs";
import { join } from "node:path";
import type { Account } from "./account.ts";
import { ExperimentError } from "./errors.ts";
import type { Home } from "./home.ts";
import type { Live } from "./live.ts";
import { watchMemory } from "./memory-watch.ts";
import { callsOf, type Servers } from "./models.ts";
import { hasBranch, takeOver, wordsFor } from "./parts.ts";
import { runProduct, type Said } from "./product.ts";
import { playedReader, type Reader, readyMemory, type Search, searchAndRead } from "./searching.ts";
import type { ArmSettings, ExperimentSettings } from "./settings.ts";

export interface Place {
  readonly settings: ExperimentSettings;
  readonly task: string;
  readonly prompt: string;
  readonly home: Home;
  readonly servers: Servers;
  /** The models of the person in the place of the played ones. */
  readonly live: Live | null;
  /** A folder with parts that stand in for those of the store, as in a trial. */
  readonly parts: string | null;
  /** Gets the end of each thing that a way starts. */
  readonly opened: (() => Promise<unknown>)[];
  readonly signal: AbortSignal;
}

export interface Done {
  readonly exit: number | null;
  readonly ms: number;
  readonly beginMs: number;
  /** Null when there is none, and then `why` says the reason. */
  readonly answer: string | null;
  readonly why: string;
  readonly more: Account["more"];
  /** Measured when the account of the task stands. */
  readonly after?: () => Promise<Account["more"]>;
}

/** `beginMs` is the time since the beginning of the arm, for the moment in which the work itself begins. */
export type Way = (place: Place, beginMs: () => number) => Promise<Done>;

export function wayOf({ search, workers }: ArmSettings): Way {
  if (search !== null) return byMemory(search);
  return workers === null ? byProgram : byParts(workers);
}

/** The program does the task, with its own command. */
const byProgram: Way = async (place, beginMs) => {
  const before = beginMs();
  return doneWith(await runIn(place, process.cwd()), before, {});
};

/** The command `run`, as the settings of the task and of the arm have it. */
async function runIn(
  { settings, task, prompt, home, live, parts, signal }: Place,
  cwd: string,
  words: readonly string[] = [],
): Promise<Said> {
  const checks = settings.tasks.get(task)?.checks ?? [];
  return await runProduct(
    [
      ...["run", "-", "--json", "--mode", "accept-edits", "--no-servers"],
      ...checks.flatMap((command) => ["--check", command]),
      ...[...settings.arm.options, ...words, ...(parts === null ? [] : ["--parts", parts])],
      ...(live?.words ?? []),
    ],
    { goal: prompt, env: { ...process.env, APP_HOME: home.path }, cwd, signal },
  );
}

const doneWith = (
  { exit, ms, result, notes }: Said,
  beginMs: number,
  more: Account["more"],
): Done => ({
  ...{ exit, ms, beginMs, more },
  answer: result === null ? null : (result.answer ?? ""),
  why: `the program gave no receipt (exit ${exit}): ${notes.trim().split("\n").at(-1) ?? ""}`,
});

/** The same pieces for so many agents, and then all of it once more with everything warm. */
const byParts =
  (workers: number): Way =>
  async (place, beginMs) => {
    const { settings, task, servers, home, live } = place;
    const { env } = process;
    const work = process.cwd();
    const { parts = [], isWarm = false } = settings.tasks.get(task) ?? {};
    const words = wordsFor(parts, workers);
    const again = join(env.TMPDIR ?? work, "again");
    if (isWarm) cpSync(work, again, { recursive: true });
    const before = beginMs();
    const memory = watchMemory(process.pid);
    const said = await runIn(place, work, words).finally(memory);
    const memory_mb = await memory();
    const named = said.result === null ? null : await branchOf(home, said.result.run_id);
    // A played model does every part, so a branch that is missing is a fault then. One of the person can fail at all of them.
    const isMissing = live !== null && named !== null && !hasBranch(work, env, named);
    const branch = isMissing ? null : named;
    const conflicts = workers === 1 || branch === null ? 0 : takeOver(work, env, branch);
    const done = doneWith(said, before, { workers, conflicts, memory_mb });
    if (!isWarm) return done;
    return {
      ...done,
      async after() {
        const known = callsOf(servers).length;
        for (const server of servers.values()) await server.again();
        const { ms, result } = await runIn(place, again, words);
        if (
          callsOf(servers)
            .slice(known)
            .some(({ is_recorded }) => !is_recorded)
        )
          throw new ExperimentError("ERR_RECORDING_GAP", `${task} could not be played again`);
        return { warm_ms: result === null ? null : ms };
      },
    };
  };

/** The branch on which everything that was accepted came together. A part that was given up has one of its own. */
async function branchOf({ system }: Home, run_id: string): Promise<string | null> {
  const { session_id } = await system.call("run.get", { run_id });
  return (await system.call("ledger.session_get", { session_id })).git_branch;
}

/** The question goes to the memory, and what it finds to a reader. */
const byMemory =
  (mode: string): Way =>
  async ({ settings, task, prompt, home, servers, live, opened, signal }, beginMs) => {
    const query = settings.tasks.get(task)?.query ?? null;
    const server = servers.get(settings.defaultModel);
    if (query === null || (server === undefined && live === null))
      throw new ExperimentError("ERR_SETTINGS_INVALID", `${task} says no query`);
    const reader: Reader =
      server === undefined
        ? (question) => readByProgram(question, { home, live, signal })
        : playedReader(server, settings.defaultModel);
    const search: Search = {
      ...{ mode, query, prompt, reader, opened },
      ...{ work: process.cwd(), folder: settings.folder, home: home.path, env: process.env },
    };
    const vectors = await readyMemory(search);
    const before = beginMs();
    return { beginMs: before, ...(await searchAndRead(search, vectors)) };
  };

/** A model of the person reads in a run of the program, so its request goes the way of every other one. It has no tool, and only answers. */
async function readByProgram(
  { rule, text }: Parameters<Reader>[0],
  { home, live, signal }: Pick<Place, "home" | "live" | "signal">,
): ReturnType<Reader> {
  const said = await runProduct(
    [
      ...["run", "-", "--json", "--mode", "ask", "--tools", "none", "--no-check", "--no-servers"],
      ...(live?.words ?? []),
    ],
    {
      ...{ goal: `${rule}\n\n${text}`, cwd: process.cwd(), signal },
      env: { ...process.env, APP_HOME: home.path },
    },
  );
  const { exit, answer, why } = doneWith(said, 0, {});
  return { exit, answer, why };
}
