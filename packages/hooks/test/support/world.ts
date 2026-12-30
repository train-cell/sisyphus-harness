/**
 * Hooks as the program has them, with somebody who watches: real scripts that the owner has approved, the sandbox, the record and the
 * rules of the real kernel. The parts are those of `src/connect.ts`. A test sees which hook was started with what, and what was written down.
 */
import { spawnSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import {
  type ContractTypes,
  KernelClient,
  problems as problemsOf,
  type Schema,
} from "@harness/protocol";
import { type Clock, type RunGrant, systemClock, type Values } from "@harness/runtime";
import { kernelsOf } from "../../../protocol/test/client/support/real-kernel.ts";
import { writeTool } from "../../../tools/src/core/file-tools.ts";
import { ToolRegistry } from "../../../tools/src/registry.ts";
import { type HookProblem, RunHooks, type RunHooksOptions } from "../../src/hooks.ts";
import { type HookExecution, type HookLog, type HookRecord, KernelHookLog } from "../../src/log.ts";
import { type HookInput, kernelRights, type Recheck } from "../../src/rights.ts";
import {
  type HookEnd,
  type HookRunner,
  type HookStart,
  KernelHookRunner,
} from "../../src/runner.ts";
import { HookSet } from "../../src/set.ts";
import { type Act, nameIn, scriptOf } from "./acts.ts";
import { approve, newFolder, writeHook } from "./folder.ts";
import { processesOf } from "./processes.ts";

export type TestHook = Partial<ContractTypes["HookManifest"]> & {
  readonly hook_id: string;
  /** Without it the hook is the program of its manifest. */
  readonly act?: Act;
  /** Its script gets one more line after the owner has approved it. */
  readonly isChanged?: boolean;
};

/** watches: the real runner of the program. It says who was started with what, and lets the test do something at that moment. */
export class WatchedRunner implements HookRunner {
  readonly asked: { readonly id: string; readonly input: HookInput }[] = [];
  /** Beside a hook, from the moment in which it is started. */
  meanwhile: (id: string, input: HookInput) => Promise<void> | void = () => undefined;
  /** After a hook has ended, and before anybody hears of it. */
  afterwards: (id: string) => Promise<void> | void = () => undefined;
  readonly #runner: KernelHookRunner;

  constructor(runner: KernelHookRunner) {
    this.#runner = runner;
  }

  async run(start: HookStart, signal: AbortSignal): Promise<HookEnd> {
    const id = nameIn(start.words);
    const input = JSON.parse(start.input) as HookInput;
    this.asked.push({ id, input });
    const beside = this.meanwhile(id, input);
    const end = await this.#runner.run(start, signal);
    await beside;
    await this.afterwards(id);
    return end;
  }
}

/** watches: the real record of the program, with a copy of each line for the test. */
export class WatchedLog implements HookLog {
  readonly records: HookRecord[] = [];
  readonly #log: KernelHookLog;

  constructor(log: KernelHookLog) {
    this.#log = log;
  }

  async add(record: HookRecord): Promise<void> {
    await this.#log.add(record);
    this.records.push(record);
  }

  executions(turn: number): readonly HookExecution[] {
    return this.#log.executions(turn);
  }
}

export interface TestHooks {
  readonly hooks: RunHooks;
  readonly runner: WatchedRunner;
  readonly log: WatchedLog;
  readonly problems: HookProblem[];
  /** The calls whose rights were looked up in the kernel. */
  readonly judged: HookInput[];
  /** The connection for the record and the rights is gone. The hooks themselves have others. */
  loseConnection(): void;
}

const open: (() => void)[] = [];

export function closeWatched(): void {
  for (const close of open.splice(0)) close();
}

interface Place {
  readonly home: string;
  readonly grant: RunGrant;
  /** The tools of the run. Without a run around it there is the one that writes files. */
  readonly registry?: ToolRegistry;
  readonly clock?: Clock;
}

/** Nobody has given this kernel a key, so a reader is shown every text as it is. */
const asItIs = async (text: string) => text;

export async function hooksOf(
  { home, grant, clock = systemClock, registry = new ToolRegistry([writeTool(asItIs)]) }: Place,
  all: readonly TestHook[],
  extra: Partial<RunHooksOptions> = {},
): Promise<TestHooks> {
  const folder = newFolder();
  for (const { act, isChanged = false, ...manifest } of all) {
    const { hook_id } = manifest;
    // A computer with other work too needs more than the two seconds of a guard.
    const extraOf = { timeout_ms: 20_000, ...manifest };
    const script = act === undefined ? null : scriptOf(hook_id, act);
    await approve(home, writeHook(folder, hook_id, extraOf, script));
    if (isChanged) writeHook(folder, hook_id, extraOf, `${script}// ένα γράμμα\n`);
  }
  const { run } = grant;
  const { contract } = run;
  const set = await HookSet.open({
    ...{ appHome: home, folders: [folder], projectRoot: contract.project.root },
  });
  const client = await KernelClient.connect({ appHome: home, as: "system" });
  const inKernel = new KernelHookRunner({ appHome: home, run, client });
  open.push(() => {
    inKernel.close();
    client.close();
  });
  const runner = new WatchedRunner(inKernel);
  const log = new WatchedLog(
    new KernelHookLog({
      ...{ client, contract, clock, modelId: "replay-model", providerId: "local-replay" },
      startedMs: Date.parse(run.created_at),
    }),
  );
  const problems: HookProblem[] = [];
  const judged: HookInput[] = [];
  const toolOf = ({ tool_name }: HookInput) => registry.get(tool_name ?? "");
  const { signal } = new AbortController();
  // watches: what is judged again. The same two answers as in the program (`packages/cli/src/work/assemble.ts`): the schema of the tool and its own requests.
  const recheck: Recheck = {
    misfit: (input) => {
      const tool = toolOf(input);
      if (tool === undefined) return "nobody knows this tool";
      return problemsOf(tool.parameters as Schema, input.arguments as Values)[0] ?? null;
    },
    right: kernelRights(client, run.run_id, async (input) => {
      judged.push(input);
      const values = input.arguments as Values;
      return (await toolOf(input)?.asks(values, { contract, reader: "model", signal })) ?? [];
    }),
  };
  const hooks = new RunHooks({
    ...{ set, runner, log, recheck, clock },
    onProblem: (problem) => problems.push(problem),
    ...extra,
  });
  return { hooks, runner, log, problems, judged, loseConnection: () => client.close() };
}

/** A call of the write tool, as the pipeline of the tools tells it to the hooks. */
export const inputOf = (extra: Partial<HookInput> = {}): HookInput => ({
  event: "PreToolUse",
  session_id: "session-1",
  run_id: "run-1",
  project_id: "demo",
  tool_class: "write",
  tool_name: "write",
  arguments: { path: "src/σημείωση.md", text: "γειά" },
  ...extra,
});

export const never = new AbortController().signal;

/** The programs that the kernel of this home has started, each with its number and its words. */
function childrenOf(home: string): string[] {
  return kernelsOf(home).flatMap((kernel) => {
    const { stdout } = spawnSync("/usr/bin/pgrep", ["-P", String(kernel), "-fl", "."], {
      encoding: "utf8",
    });
    return stdout.split("\n").filter(Boolean);
  });
}

/** Waits until a process has this name. */
export async function named(name: string): Promise<void> {
  const until = Date.now() + 60_000;
  while (processesOf(name).length === 0) {
    if (Date.now() > until) throw new Error(`no process has the name ${name}`);
    await pause(20);
  }
}

/**
 * The line of a command itself. On the way to it the kernel starts others: itself with another word, the look at the wall (`cat`), the wall,
 * and the shell that sets the quotas. A line without a number belongs to the words of the one above it.
 */
const COMMAND = /^\d+ (?!(?:\S*\/)?(?:harness-kernel|sandbox-exec|bwrap|cat|sh -c \[ -e) )/u;

/**
 * Waits until a command of this kernel runs, and gives the wardens, one beside each command. A warden comes first: whoever kills it before
 * the command is there has lost nothing, because the kernel does not begin the command then. The look at the wall comes between the two.
 */
export async function running(home: string): Promise<number[]> {
  const until = Date.now() + 60_000;
  for (;;) {
    const children = childrenOf(home);
    const wardens = children.filter((words) => words.includes("sandbox-warden"));
    const hasBegun = children.some((words) => COMMAND.test(words));
    if (wardens.length > 0 && hasBegun) return wardens.map((words) => Number.parseInt(words, 10));
    if (Date.now() > until) throw new Error("no command has begun");
    await pause(20);
  }
}

/** Whether a process still works. One that has ended and that its parent has not looked at yet does not. */
function works(pid: number): boolean {
  const { stdout } = spawnSync("/bin/ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
  return stdout.trim() !== "" && !stdout.trim().startsWith("Z");
}

/**
 * Kills whoever watches the command that runs now. Then the kernel cannot say how the command ended. On a busy computer a signal takes a
 * while: a stop that comes before the end of the warden would find it there, and the kernel would know everything about the command.
 */
export async function loseCommand(home: string): Promise<void> {
  const until = Date.now() + 60_000;
  for (const warden of await running(home)) {
    process.kill(warden, "SIGKILL");
    while (works(warden)) {
      if (Date.now() > until) throw new Error("the warden does not end");
      await pause(5);
    }
  }
}
