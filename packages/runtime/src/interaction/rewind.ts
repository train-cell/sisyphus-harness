/**
 * `rewind`: brings back the files that the harness changed, from a turn of a run on (plan §7.6). The changes are read from the
 * records of the runs, in the order in which they worked (`FileLog`). For each file, the log says what it was before the first of
 * those changes and whether the harness still has the last word on it. A file that a person has changed after the harness stays,
 * and the answer names it. A file that nobody can know about is not touched, and the answer says so.
 *
 * A rewind is a run of its own: its changes are written as the same events, so `rewind` of its ID undoes it.
 */
import { codeOf, messageOf, RuntimeError } from "../errors.ts";
import type { RunEvent, RunStore } from "../kernel/run-store.ts";
import {
  type Announced,
  BEGIN,
  type Begin,
  END,
  type End,
  type FileChange,
  FileLog,
  partsOf,
  type Unknown,
} from "./file-log.ts";
import { dropPart, isSame, look, type MaybeFile, putBack, type Seen, takeAway } from "./files.ts";
import { keptOf } from "./snapshots.ts";
import { type KeyOf, keysOn, otherSpelling } from "./spelling.ts";

export interface Target {
  readonly session: string;
  /** The run where the rewind starts. A rewind of a rewind is the ID of that rewind. */
  readonly run: string;
  /** Turn N and the turns after it are undone. Without it, every change of the run is. */
  readonly turn?: number;
}

/** The record of one run, in the order in which it worked. */
export interface RunRecord {
  readonly runId: string;
  readonly events: readonly Pick<RunEvent, "payload">[];
  /** It had not ended when somebody asked for its events, so it may be at work. */
  readonly isOpen?: boolean;
}

export interface Action {
  readonly path: string;
  /** The state to bring back: what the file was before the calls. Null: it is taken away. */
  readonly to: MaybeFile;
  /** What the file is now, with the handles that the harness has of it: it must still be so when it is changed. Null: there is no file. */
  readonly now: MaybeFile;
}

export interface Note {
  readonly path: string;
  readonly why: string;
}

export interface Plan {
  readonly target: Target;
  readonly actions: readonly Action[];
  /** What somebody else has changed after the harness, and names that this disk takes for the same: it stays. */
  readonly kept: readonly Note[];
  /** Files whose state nobody knows, or whose content was not kept: they are not touched. The path "." is for a whole command. */
  readonly unknown: readonly Note[];
}

export interface Done {
  readonly rewind: string;
  readonly restored: readonly string[];
  readonly removed: readonly string[];
  readonly kept: readonly Note[];
  readonly unknown: readonly Note[];
  readonly failed: readonly Note[];
}

/** What applying needs: the record of the rewind itself, and the content that was kept by the runs before it. */
export interface Applying {
  readonly record: Pick<RunStore, "append" | "keep">;
  readonly read: (handles: readonly string[]) => Promise<Buffer>;
}

const turnOf = (event: Pick<RunEvent, "payload">): number | undefined => {
  const { turn } = event.payload as { turn?: unknown };
  return typeof turn === "number" ? turn : undefined;
};

/** The changes of the runs of a session from the target on. The events of the target before its turn are left out. */
export function logOf(runs: readonly RunRecord[], target: Target, keyOf?: KeyOf): FileLog {
  const from = runs.findIndex((run) => run.runId === target.run);
  if (from < 0) throw new RangeError(`the run ${target.run} is not in the session`);
  const log = new FileLog(keyOf);
  for (const [index, run] of runs.slice(from).entries()) {
    const events =
      index === 0 && target.turn !== undefined
        ? run.events.filter(
            (event) => (turnOf(event) ?? Number.MAX_SAFE_INTEGER) >= (target.turn ?? 0),
          )
        : run.events;
    log.add(run.runId, events);
  }
  return log;
}

/** Takes the half written files away that a killed rewind has left beside the files of the project. One that is at work needs its own. */
export async function dropParts(root: string, runs: readonly RunRecord[]): Promise<void> {
  const log = new FileLog();
  for (const { runId, events, isOpen } of runs) if (isOpen !== true) log.add(runId, events);
  for (const { path, call_id } of log.cut) await dropPart(root, path, call_id);
}

const UNKNOWN: Readonly<Record<Unknown["reason"], (summary: string) => string>> = {
  large: () => "the project has more files than the snapshots keep: the rest is not known",
  cut: (summary) => `a change of the harness was cut off, so nobody knows what it did (${summary})`,
  background: (summary) =>
    `it began a job in the background, and nobody has seen which files the job changed (${summary})`,
};

/** What a rewind of the target would do, read without changing anything. */
export async function planRewind(
  root: string,
  runs: readonly RunRecord[],
  target: Target,
): Promise<Plan> {
  const log = logOf(runs, target, await keysOn(root));
  const actions: Action[] = [];
  const kept: Note[] = [];
  const unknown: Note[] = log.unknown.map(({ reason, summary }) => ({
    path: ".",
    why: UNKNOWN[reason](summary),
  }));
  for (const path of log.paths) {
    const { action, stays, unsure } = await fateOf(root, log, path);
    if (action !== undefined) actions.push(action);
    if (stays !== undefined) kept.push({ path, why: stays });
    if (unsure !== undefined) unknown.push({ path, why: unsure });
  }
  return { target, actions, kept, unknown };
}

/** What a rewind would do with one file: what it does, why something of it stays, and why it is not touched. */
interface Fate {
  readonly action?: Action;
  readonly stays?: string;
  readonly unsure?: string;
}

async function fateOf(root: string, log: FileLog, path: string): Promise<Fate> {
  let seen: Seen | null;
  try {
    seen = await look(root, path);
  } catch (error) {
    const code = codeOf(error, "ERR_REWIND");
    return { unsure: `it cannot be looked at now (${code}), so nobody knows what it is` };
  }
  const now = seen?.state ?? null;
  const way = log.wayBack(path, now);
  if (way === "foreign") return { stays: now === null ? TAKEN_AWAY : CHANGED };
  let fate: Fate = {};
  if (now !== null && (way === "nothing" || way.to !== null) && log.hasNames(path)) {
    const other = await otherSpelling(root, path);
    if (other !== null) fate = { stays: `only the letters of its name: it is ${other}` };
  }
  if (way === "nothing" || (now === null && way.to === null)) return fate;
  if (way.to !== null && way.to.content === undefined)
    return { ...fate, unsure: "its content was not kept, so it is not touched" };
  // Every rewind can be undone, so what could not come back is not taken away either.
  if (seen !== null && seen.content === null)
    return { ...fate, unsure: "it is too long to be kept, so it could not come back" };
  return { ...fate, action: { path, to: way.to, now: way.left } };
}

/** Whether a rewind of the first of these runs would bring something back now. The first such file is enough. */
export async function canRewind(root: string, runs: readonly RunRecord[]): Promise<boolean> {
  if (runs.every(({ events }) => events.length === 0)) return false;
  const log = new FileLog(await keysOn(root));
  for (const { runId, events } of runs) log.add(runId, events);
  for (const path of log.paths)
    if ((await fateOf(root, log, path)).action !== undefined) return true;
  return false;
}

const CHANGED = "changed after the harness by somebody else, so it stays";
const TAKEN_AWAY = "taken away after the harness by somebody else, so it does not come back";

/**
 * Does it. Each file is looked at again just before it changes, and is left as it is when it changed since the plan. The rewind writes
 * its own record first: the state before each change, and the state after it.
 */
export async function applyRewind(
  root: string,
  plan: Plan,
  applying: Applying,
  rewindId: string,
): Promise<Done> {
  const { record } = applying;
  const restored: string[] = [];
  const removed: string[] = [];
  const failed: Note[] = [];
  const changes: FileChange[] = [];
  const files: Announced[] = [];
  const before = new Map<string, MaybeFile>();
  const ready: Action[] = [];
  for (const action of plan.actions) {
    let seen: Seen | null;
    try {
      seen = await look(root, action.path);
    } catch (error) {
      failed.push({
        path: action.path,
        why: `${codeOf(error, "ERR_REWIND")}: it cannot be looked at, so it was left as it is`,
      });
      continue;
    }
    if (!isSame(seen?.state ?? null, action.now)) {
      failed.push({ path: action.path, why: "somebody changed the file, so it was left as it is" });
      continue;
    }
    // What the harness left is in the store already, and the event below names it again.
    const was = action.now?.content === undefined ? await keptOf(record, seen) : action.now;
    before.set(action.path, was);
    files.push({ path: action.path, before: was, after_sha256: action.to?.sha256 ?? null });
    ready.push(action);
  }
  // The files are written in parts, as a change writes its own: the record of the rewind is read like any other.
  const beginParts = partsOf(files);
  for (const [index, part] of beginParts.entries()) {
    const begin: Begin = {
      phase: BEGIN,
      turn: 1,
      call_id: rewindId,
      summary: `rewind of ${plan.target.run}`,
      files: part,
      covered: true,
      more: index < beginParts.length - 1,
    };
    await record.append({ type: "status", payload: begin });
  }
  const outcomes = new Map<Action, FileChange | Note | null>();
  const one = async (action: Action): Promise<void> => {
    const was = before.get(action.path) ?? null;
    try {
      if (action.to === null) {
        if (action.now !== null) await takeAway(root, action.path, action.now);
      } else {
        const content = await applying.read(action.to.content ?? []);
        await putBack(root, action.path, action.now, { state: action.to, content }, rewindId);
      }
      const is = await look(root, action.path);
      const after = isSame(is?.state ?? null, action.to) ? action.to : await keptOf(record, is);
      outcomes.set(action, isSame(was, after) ? null : { path: action.path, before: was, after });
    } catch (error) {
      const why = `${codeOf(error, "ERR_REWIND")}: ${messageOf(error)}`;
      outcomes.set(action, { path: action.path, why });
    }
  };
  // Nothing is put back before the last one is taken away: it can stand in the place of a folder.
  await sideBySide(
    ready.filter(({ to }) => to === null),
    one,
  );
  await sideBySide(
    ready.filter(({ to }) => to !== null),
    one,
  );
  for (const action of ready) {
    const outcome = outcomes.get(action) ?? null;
    if (outcome !== null && "why" in outcome) {
      failed.push(outcome);
      continue;
    }
    (action.to === null ? removed : restored).push(action.path);
    if (outcome !== null) changes.push(outcome);
  }
  const endParts = partsOf(changes);
  for (const [index, part] of endParts.entries()) {
    const end: End = {
      phase: END,
      turn: 1,
      call_id: rewindId,
      changes: part,
      more: index < endParts.length - 1,
    };
    await record.append({ type: "status", payload: end });
  }
  return { rewind: rewindId, restored, removed, kept: plan.kept, unknown: plan.unknown, failed };
}

/** Each file waits for the disk, and several can wait together. A file has at most 16 MiB, so that is also what the memory holds. */
const AT_ONCE = 8;

async function sideBySide<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const waiting = items[Symbol.iterator]();
  const worker = async () => {
    for (const item of waiting) await work(item);
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}

/**
 * Makes the named paths of `into` match `from` as far as the files go: a file that `from` does not have is taken away in `into`. The copy
 * of a project lacks the files of its changes that are in no commit, so a fork with files brings the ones that the runs changed in this
 * way, and then plans its rewind there. Only `into` is written. A file too long to read from `from` is an error, not a guess.
 */
export async function copyFiles(
  from: string,
  into: string,
  paths: readonly string[],
): Promise<void> {
  for (const path of paths) {
    const now = await look(from, path);
    const there = await look(into, path);
    if (now === null) {
      if (there !== null) await takeAway(into, path, there.state);
      continue;
    }
    if (now.content === null) {
      throw new RuntimeError(
        "ERR_REWIND",
        `${path} is too long to copy, so the copy cannot have its state`,
      );
    }
    await putBack(into, path, there?.state ?? null, { state: now.state, content: now.content });
  }
}
