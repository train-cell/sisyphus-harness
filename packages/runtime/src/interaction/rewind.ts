/**
 * `rewind`: brings back the files that the harness changed after an entry of a run (plan §7.6). For each file that the calls of the
 * harness touched, three states are compared: what it was before the first of those calls (B), what the last of those calls left
 * (L), and what it is now (C). A file that is still as the harness left it (C = L) goes back to B. A file that a person has changed
 * (C is neither B nor L) stays, and the answer names it. A file that cannot be known (a call that was cut off, a project with
 * too many files, a file whose content was not kept) is not touched, and the answer says so.
 *
 * A rewind is a change of its own: its manifests and its log records are kept under `rewind:ID`, so it can be undone the same way.
 */
import { randomBytes } from "node:crypto";
import {
  capture,
  type Entry,
  entryNow,
  type LogRecord,
  type Manifest,
  putEntry,
  removeEntry,
  type Store,
  sameEntry,
} from "./work-tree.ts";

export interface Target {
  readonly session: string;
  /** A run of the session, or the name of a rewind (`rewind:ID`). */
  readonly run: string;
  /** Turn N and the turns after it are undone. Without it, every change of the run is. */
  readonly turn?: number;
}

export interface Action {
  readonly path: string;
  /** The state to bring back: what the files were before the calls. Null: the file is taken away. */
  readonly to: Entry | null;
  /** What the harness left the file as. Only while the file is still so, it is brought back. */
  readonly left: Entry | null;
}

export interface Note {
  readonly path: string;
  readonly why: string;
}

export interface Plan {
  readonly target: Target;
  readonly actions: readonly Action[];
  /** Files that a person changed after the harness: they stay. */
  readonly kept: readonly Note[];
  /** Files whose state nobody knows: they are not touched. */
  readonly unknown: readonly Note[];
  /** Calls of the target that the plan read. */
  readonly calls: number;
}

export interface Done {
  readonly rewind: string;
  readonly restored: readonly string[];
  readonly removed: readonly string[];
  readonly kept: readonly Note[];
  readonly unknown: readonly Note[];
  readonly failed: readonly Note[];
}

interface Call {
  readonly id: string;
  readonly turn: number;
  begin: string | null;
  end: string | null;
}

/** The newest run of a session that has a change in the record, so that `rewind SESSION` has a run to go back in. */
export async function latestRunOf(store: Store, session: string): Promise<string | null> {
  let run: string | null = null;
  for (const record of await store.log()) {
    if (record.session === session) run = record.run;
  }
  return run;
}

/** What a rewind would do, and what it would leave. Nothing is written, except the manifest of the present state. */
export async function planRewind(root: string, store: Store, target: Target): Promise<Plan> {
  const calls = callsOf(await store.log(), target.run, target.turn ?? 0);
  const kept: Note[] = [];
  const unknown: Note[] = [];
  if (calls.length === 0) return { target, actions: [], kept, unknown, calls: 0 };

  // B: the state before the first call that changed a file. L: the state the last such call left (null: taken away).
  const before = new Map<string, Entry | null>();
  const left = new Map<string, Entry | null>();
  let partial = false;
  const manifests = new Map<string, Manifest>();
  const manifestOf = async (id: string): Promise<Manifest> => {
    const known = manifests.get(id) ?? (await store.manifest(id));
    manifests.set(id, known);
    if (known.partial) partial = true;
    return known;
  };

  for (const call of calls) {
    if (call.end === null || call.begin === null) continue;
    const start = await manifestOf(call.begin);
    const end = await manifestOf(call.end);
    for (const name of new Set([...Object.keys(start.entries), ...Object.keys(end.entries)])) {
      const b = start.entries[name];
      const a = end.entries[name];
      if (sameEntry(b, a)) continue;
      if (!before.has(name)) before.set(name, b ?? null);
      left.set(name, a ?? null);
    }
  }

  const current = await capture(root, store);
  if (current.partial) partial = true;
  const actions: Action[] = [];
  for (const name of [...left.keys()].sort()) {
    const b = before.get(name) ?? null;
    const l = left.get(name) ?? null;
    const now = current.entries[name] ?? null;
    const path = (b ?? l ?? now)?.path ?? name;
    if (sameEntry(b ?? undefined, l ?? undefined)) continue;
    if (sameEntry(now ?? undefined, b ?? undefined)) continue;
    if (!sameEntry(now ?? undefined, l ?? undefined)) {
      kept.push({ path, why: "changed by a person after the harness, so it stays" });
      continue;
    }
    if (unkept(b) || unkept(l)) {
      unknown.push({ path, why: "its content was not kept, so it cannot be brought back" });
      continue;
    }
    actions.push({ path, to: b, left: l });
  }

  // A call that was cut off may have changed anything. What differs from its own start is not known, and is not touched.
  for (const call of calls) {
    if (call.end !== null || call.begin === null) continue;
    const start = await manifestOf(call.begin);
    for (const name of new Set([...Object.keys(start.entries), ...Object.keys(current.entries)])) {
      if (left.has(name) || sameEntry(start.entries[name], current.entries[name])) continue;
      const path = (start.entries[name] ?? current.entries[name])?.path ?? name;
      unknown.push({ path, why: "a change of the harness was cut off, so nobody knows" });
    }
  }
  if (partial) {
    unknown.push({
      path: ".",
      why: "the project has more files than the snapshots keep: the rest is not known",
    });
  }
  return {
    target,
    actions: actions.sort((x, y) => x.path.localeCompare(y.path)),
    kept: kept.sort((x, y) => x.path.localeCompare(y.path)),
    unknown,
    calls: calls.length,
  };
}

/**
 * Makes the plan so. Under the lock of the store, each file is checked again just before it is written, so that a person who saved
 * in the same moment keeps the save. The change is logged as a change of its own, under `rewind:ID`.
 */
export async function applyRewind(root: string, store: Store, plan: Plan): Promise<Done> {
  const rewind = `rewind:${randomBytes(6).toString("hex")}`;
  return store.locked(async () => {
    const restored: string[] = [];
    const removed: string[] = [];
    const kept: Note[] = [...plan.kept];
    const failed: Note[] = [];
    await record(store, plan.target.session, rewind, "begin", await capture(root, store));
    for (const action of plan.actions) {
      const path = action.path;
      try {
        const now = await entryNow(root, path, store);
        if (!sameEntry(now ?? undefined, action.left ?? undefined)) {
          kept.push({ path, why: "changed by a person after the plan was made, so it stays" });
          continue;
        }
        if (action.to === null) {
          await removeEntry(root, path);
          removed.push(path);
        } else {
          await putEntry(root, action.to, store);
          restored.push(path);
        }
      } catch (error) {
        failed.push({ path, why: error instanceof Error ? error.message : String(error) });
      }
    }
    await record(store, plan.target.session, rewind, "end", await capture(root, store));
    return { rewind, restored, removed, kept, unknown: [...plan.unknown], failed };
  });
}

/**
 * The calls from the first record of the target on, in the order of the log, whichever run or rewind made them: changes over
 * several runs and turns add up to the oldest state, and a rewind that came after is one of them. A call is one begin and one end.
 */
function callsOf(records: readonly LogRecord[], run: string, from: number): Call[] {
  const start = records.findIndex((record) => record.run === run && record.turn >= from);
  if (start < 0) return [];
  const calls = new Map<string, Call>();
  for (const record of records.slice(start)) {
    const id = `${record.run}\u0000${record.call}`;
    const call = calls.get(id) ?? { id, turn: record.turn, begin: null, end: null };
    if (record.phase === "begin") call.begin = record.manifest;
    else call.end = record.manifest;
    calls.set(id, call);
  }
  return [...calls.values()];
}

/** A file whose content was not kept: it can be recognised, but not written back. */
function unkept(entry: Entry | null): boolean {
  return entry !== null && entry.kind === "file" && entry.sha256 === null;
}

async function record(
  store: Store,
  session: string,
  rewind: string,
  phase: "begin" | "end",
  manifest: Manifest,
): Promise<void> {
  await store.append({
    at: new Date().toISOString(),
    session,
    run: rewind,
    turn: 0,
    call: rewind,
    phase,
    manifest: manifest.id,
  });
}
