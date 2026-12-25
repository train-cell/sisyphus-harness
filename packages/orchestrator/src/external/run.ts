/**
 * The run of an external worker (plan §8.6). It is a run like that of our own agents, with a contract, a time and a receipt, but instead of
 * asking a model it starts one program. What it gives back is a diff and evidence. The checks of the contract decide as always, and after them
 * the stage and our review.
 */
import { gitIn } from "@harness/context";
import {
  type CheckRunner,
  type Leading,
  leadTask,
  NO_USE,
  type ResultReceipt,
  type RunStore,
  TaskOver,
  type Usage,
} from "@harness/runtime";
import { type CommandEnd, visible } from "@harness/tools";
import { commandsOf } from "../lead/judge.ts";
import { type Changes, changesIn } from "../stage/changes.ts";
import { endOf } from "../text.ts";
import { orderFor } from "./order.ts";
import { type Around, start } from "./start.ts";
import { type Problem, problemIn } from "./verdict.ts";
import type { ExternalWorker, Reported, Said } from "./worker.ts";

export interface Ready {
  /** Where the program lies, as its owner has agreed to it. */
  readonly program: string;
  /** Which file that is now, behind every link. Another text means that another program lies there. */
  readonly file: string;
  readonly node: string | null;
  /** The most time that it gets for one part. */
  readonly mostMs: number;
}

export interface Refused {
  readonly refused: string;
}

export interface OutsideWork extends Around {
  readonly store: RunStore;
  readonly checks: CheckRunner;
  readonly worker: ExternalWorker;
  /** Asked before the question to the person and again after the yes, because its owner can switch it off at any time. */
  readonly ready: () => Promise<Ready | Refused>;
  /** The checks of the whole task. */
  readonly commands: readonly string[];
  readonly signal: AbortSignal;
}

export interface Worked {
  readonly receipt: ResultReceipt;
  readonly answer: string;
  /** Why its work does not count, in words. Null when only the checks have something to say. */
  readonly why: string | null;
  /** False when another try of the same worker would end in the same way. */
  readonly again: boolean;
  /** The program was started in this run, also when nobody knows how that ended. */
  readonly hasBegun: boolean;
  readonly evidence: Evidence | null;
}

/** What the record has about one start. */
export interface Evidence {
  readonly worker: string;
  readonly program: string;
  readonly end: string;
  readonly code: number | null;
  readonly duration_ms: number;
  /** Processes that it had started and that were still there. The kernel has ended them. */
  readonly left_behind: number;
  readonly effect_id: string | null;
  /** The first ones that it has changed. */
  readonly files: readonly string[];
  /** How many more there are. */
  readonly more_files: number;
  /** Numbers that the worker has said about itself. Null: nobody knows them. */
  readonly reported_by_worker: Reported | null;
}

const PHASE = "external";
/** Something was used, and nobody of us has counted it. */
const UNKNOWN_USE: Usage = {
  ...{ input_uncached_tokens: null, input_cached_tokens: null },
  ...{ output_tokens: null, cost_usd: null },
};
const SHORTEST_MS = 1_000;

export async function workOutside(work: OutsideWork): Promise<Worked> {
  const { contract, store, checks, worker, signal } = work;
  let problem: Problem | null = null;
  let evidence: Evidence | null = null;
  let hasBegun = false;
  // It can write only in its own copy, and there everybody sees what it has done. So nothing of it stays unknown.
  for (const { effect_id } of (await store.open()).openEffects) await store.reconcile(effect_id);
  const usage = async () => (hasBegun ? UNKNOWN_USE : NO_USE);
  const { receipt, answer } = await leadTask(
    contract,
    { store, checks, usage, signal },
    async (at) => {
      const stop = (found: Problem): never => {
        problem = found;
        throw new TaskOver("failed", found.reason);
      };
      const refuse = async (found: Problem): Promise<never> => {
        const payload = { phase: PHASE, step: "refused", worker: worker.name, why: found.why };
        await at.append({ type: "status", payload });
        return stop(found);
      };
      hasBegun = at.events.some(({ payload }) => stepIn(payload) === "begins");
      if (hasBegun)
        return refuse({
          ...{ reason: "external_cut", again: true },
          why: "the program around it was gone while it worked, so nobody knows whether it had finished",
        });
      const once = await oneStart(work, at, () => {
        hasBegun = true;
      });
      if ("refused" in once)
        return refuse({ reason: "external_refused", why: once.refused, again: false });
      evidence = once.evidence;
      return once.problem === null ? { text: once.text, isSaid: false } : stop(once.problem);
    },
  );
  // TypeScript does not see that `leadTask` has called the function above.
  const found = problem as Problem | null;
  const { why = null, again = true } = found ?? {};
  return { receipt, answer, evidence, hasBegun, why, again };
}

const stepIn = (payload: unknown): unknown => {
  const { phase, step } = payload as { phase?: unknown; step?: unknown };
  return phase === PHASE ? step : null;
};

async function oneStart(
  work: OutsideWork,
  at: Leading,
  begun: () => void,
): Promise<
  Refused | { readonly text: string; readonly problem: Problem | null; readonly evidence: Evidence }
> {
  const { contract, worker } = work;
  const { root } = contract.project;
  const ready = await work.ready();
  if ("refused" in ready) return ready;
  const { program, file, node, mostMs } = ready;
  const wallMs = timeFor(mostMs, at.until);
  const argv = worker.command({ program, node, order: orderFor(contract.goal) });
  const begins = async () => {
    await at.append({
      type: "status",
      payload: { phase: PHASE, step: "begins", worker: worker.name, program, wall_ms: wallMs },
    });
    begun();
  };
  const changed = async (): Promise<string | null> => {
    const now = await work.ready();
    if ("refused" in now) return now.refused;
    return now.program === program && now.file === file
      ? null
      : `another program lies there since you were asked: ${now.program}`;
  };
  const wish = { name: worker.name, argv, wallMs, changed, begins };
  const started = await start(work, wish, at.signal).catch((error: unknown) => {
    at.signal.throwIfAborted();
    if ((error as { effect?: unknown }).effect === "unknown")
      throw new TaskOver("failed", "effect_unknown");
    throw error;
  });
  if ("refused" in started) return started;
  const { end, wrote } = started;
  const said = withinBounds(worker.read(wrote));
  const base = contract.base_revision ?? "HEAD";
  const changes = await changesIn(root, base);
  const { files } = changes;
  const evidence: Evidence = {
    ...{ worker: worker.name, program, end: end.end, code: end.code },
    ...{ duration_ms: end.duration_ms, left_behind: end.left_behind, effect_id: end.effect_id },
    ...{ ...firstOf(files, MOST_NAMES_BYTES), reported_by_worker: said.reported },
  };
  const problem = problemIn({
    ...{ end, wallMs, said, files },
    commands: [...work.commands, ...commandsOf(contract.acceptance_checks)],
    existed: await wasThere(root, base),
    scope: contract.editable_scope,
    isChecked: contract.acceptance_checks.some(({ required }) => required),
  });
  await at.append({
    type: "status",
    payload: {
      ...{ phase: PHASE, step: "ended", ...evidence },
      ...{ stdout: outputIn(end.stdout), stderr: outputIn(end.stderr) },
      ...(problem === null ? {} : { problem: problem.why }),
    },
    message: { content: textOf(changes) },
  });
  return { text: said.text, problem, evidence };
}

/** All that it has written is in the evidence. What goes on from here is read by people and models, and stands in lines of the record. */
const MOST_WORDS = 8_000;
const MOST_TROUBLE = 600;
/** One line of the record has 64 KiB for everything. */
const MOST_NAMES_BYTES = 24 * 1024;

const withinBounds = (said: Said): Said => ({
  ...said,
  text: endOf(visible(said.text), MOST_WORDS),
  trouble: said.trouble === null ? null : endOf(visible(said.trouble), MOST_TROUBLE),
});

/** The names at the beginning that have room together, and how many are left. */
function firstOf(files: readonly string[], most: number): Pick<Evidence, "files" | "more_files"> {
  let bytes = 0;
  const end = files.findIndex((name) => {
    bytes += Buffer.byteLength(JSON.stringify(name)) + 1;
    return bytes > most;
  });
  const first = end === -1 ? files : files.slice(0, end);
  return { files: first, more_files: files.length - first.length };
}

/** Half of what the task has left at most: when it hangs, somebody else can still do the part. */
const timeFor = (mostMs: number, until: number | null): number =>
  until === null
    ? mostMs
    : Math.max(SHORTEST_MS, Math.min(mostMs, Math.floor((until - Date.now()) / 2)));

const outputIn = ({ sha256, bytes, is_redacted }: CommandEnd["stdout"]) => ({
  evidence: `evidence://${sha256}`,
  bytes,
  is_redacted,
});

/** The diff. Of a file that git does not know yet it has the name, and its text is in the commit that is made of the copy. */
function textOf({ diff, added }: Changes): string {
  const { files, more_files } = firstOf(added, MOST_NAMES_BYTES);
  return [
    ...(diff === "" ? [] : [diff]),
    ...files.map((name) => `new file: ${name}`),
    ...(more_files === 0 ? [] : [`and ${more_files} more new files`]),
  ].join("\n");
}

/** Files of the commit with which the copy began that are different now. */
async function wasThere(root: string, base: string): Promise<readonly string[]> {
  const words = ["diff", "--name-only", "--no-renames", "--no-ext-diff", "--diff-filter=MDT", "-z"];
  return (await gitIn(root)([...words, base])).split("\0").filter((name) => name !== "");
}
