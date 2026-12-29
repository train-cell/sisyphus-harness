/**
 * Writes down what files were before and after each change of the harness (plan 7.6 "File snapshots"). It stands between the
 * runtime and any tool host, so no tool has to know of it. The state before a change is in the record before the change begins.
 *
 * The content is kept as it is, in the private store of the app home, also when it holds a credential.
 *
 * A command is judged by what the project was before and after it. Whatever somebody else writes in those moments counts as done
 * by the command: the system does not say who wrote a file.
 */
import { realpath } from "node:fs/promises";
import { codeOf, messageOf } from "../errors.ts";
import type { RunStore } from "../kernel/run-store.ts";
import type { NamedFiles, PlannedCall, ToolHost, ToolOutcome } from "../loop/ports.ts";
import { type Announced, BEGIN, END, type FileChange, partsOf } from "./file-log.ts";
import { type FileState, isSame, look, type MaybeFile, type Seen } from "./files.ts";
import { type KeyOf, keysOn } from "./spelling.ts";
import { type Moment, type Tree, WorkTree } from "./work-tree.ts";

/** The effect of a call that names its file. The target is a path of the project. */
const FILE_WRITE = "file_write";
/** Of a command that changes more files, the content of the others is not kept. Their digests are. */
const MAX_KEPT_FILES = 2_000;

export interface SnapshotOptions {
  readonly host: ToolHost;
  readonly store: Pick<RunStore, "append" | "keep">;
  /** A private folder for copies while a command runs. */
  readonly scratch: string;
  readonly maxFiles?: number;
}

export interface SnapshotHost extends ToolHost {
  /** Removes the copies. The record stays. */
  close(): Promise<void>;
}

/** The state of a file with its content kept in the store of the run, when the content is kept at all. */
export async function keptOf(store: Pick<RunStore, "keep">, seen: Seen | null): Promise<MaybeFile> {
  if (seen === null) return null;
  const { state, content } = seen;
  return content === null ? state : { ...state, content: await store.keep(content) };
}

export function withSnapshots(options: SnapshotOptions): SnapshotHost {
  const { host } = options;
  const snapshots = new Snapshots(options);
  return {
    tools: host.tools,
    plan: (call, signal) => host.plan(call, signal),
    run: (call, signal) =>
      call.tool.changes ? snapshots.around(call, signal) : host.run(call, signal),
    ...(host.probe === undefined
      ? {}
      : { probe: (effect, signal) => host.probe?.(effect, signal) ?? Promise.resolve("unknown") }),
    close: () => snapshots.close(),
  };
}

const NONE: NamedFiles = { paths: [], isAll: true };

/** What a call began with: the files that it names, or the whole project. "job": it goes on after its end. */
type Before =
  | "job"
  | { readonly named: ReadonlyMap<string, MaybeFile> }
  | {
      readonly tree: Tree;
      readonly moment: Moment;
      readonly work: WorkTree;
      readonly names: readonly string[];
      /** The project has too many files, so the tree holds only those that the command names. */
      readonly isOnlyNamed: boolean;
      readonly leftOut: readonly string[];
    };

class Snapshots {
  readonly #options: SnapshotOptions;
  #work: WorkTree | null = null;
  /** Files that a change of this run has taken away, by the key of their name. */
  readonly #gone = new Set<string>();
  #keyOf: KeyOf | null = null;

  constructor(options: SnapshotOptions) {
    this.#options = options;
  }

  async around(call: PlannedCall, signal: AbortSignal): Promise<ToolOutcome> {
    let root: string;
    let before: Before;
    try {
      root = await realpath(call.contract.project.root);
      before = await this.#begin(call, root, signal);
    } catch (error) {
      const why = `It was not run, because the files could not be kept first. ${messageOf(error)}`;
      return { ok: false, code: codeOf(error, "ERR_SNAPSHOT"), text: why, effect: "none" };
    }
    let outcome: ToolOutcome | null = null;
    try {
      outcome = await this.#options.host.run(call, signal);
      return outcome;
    } finally {
      // A job that did not begin has changed nothing. Any other stays open.
      if (before !== "job" || outcome?.effect === "none")
        // intentionally ignored: the change stays open in the record, and a rewind says that nobody knows what it did
        await this.#end(call, root, before, outcome?.goesOn === true).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    await this.#work?.close();
    this.#work = null;
  }

  async #begin(call: PlannedCall, root: string, signal: AbortSignal): Promise<Before> {
    const { effects, summary, background } = call.plan;
    const payload = { phase: BEGIN, turn: call.turn, call_id: call.callId, summary };
    if (effects.length > 0 && effects.every(({ kind }) => kind === FILE_WRITE)) {
      const named = new Map<string, MaybeFile>();
      const files: Announced[] = [];
      for (const { target, after_sha256 } of effects) {
        const before = await this.#kept(await look(root, target));
        named.set(target, before);
        files.push({ path: target, before, after_sha256: after_sha256 ?? null });
      }
      const parts = partsOf(files);
      for (const [index, part] of parts.entries()) {
        await this.#write({
          ...payload,
          files: part,
          covered: true,
          more: index < parts.length - 1,
        });
      }
      return { named };
    }
    if (background === true) {
      await this.#write({ ...payload, files: null, covered: true, background });
      return "job";
    }
    this.#work ??= new WorkTree(root, this.#options.scratch, this.#options.maxFiles);
    const { paths: names, isAll } = (await call.plan.named?.(signal)) ?? NONE;
    const work = this.#work;
    const whole = await work.look(names);
    const tree = whole ?? (await work.lookAt(names));
    const { leftOut, moment } = work;
    const covered = whole !== null && leftOut.length === 0 && isAll;
    await this.#write({ ...payload, files: null, covered });
    return { tree, moment, work, names, isOnlyNamed: whole === null, leftOut };
  }

  /** With `goesOn` the command still works: what it has changed until now is known, and the rest is that of a job. */
  async #end(call: PlannedCall, root: string, before: Before, goesOn: boolean): Promise<void> {
    const changes: FileChange[] = [];
    if (before === "job") {
      // It did not begin, so its end is empty.
    } else if ("named" in before) {
      for (const [path, was] of before.named) {
        const after = await this.#kept(await look(root, path));
        if (!isSame(was, after)) changes.push({ path, before: was, after });
      }
    } else {
      const { work, isOnlyNamed, moment } = before;
      const names = [...before.names, ...(await this.#cameBack(call, root))];
      const after = isOnlyNamed
        ? await work.lookAt(names)
        : await work.look(names, before.tree.keys());
      if (after === null) return;
      // What the look before the command has left out is not new now. A rewind would take the files of the person away.
      const isSeen = (path: string) =>
        before.tree.has(path) ||
        names.includes(path) ||
        !(
          before.leftOut.some((folder) => path.startsWith(`${folder}/`)) ||
          work.wasThere(path, moment)
        );
      changes.push(...(await this.#between(before.tree, after, work, isSeen)));
      if (changes.length > 0) {
        const keyOf = await this.#keysOn(root);
        for (const { path, after } of changes)
          this.#gone[after === null ? "add" : "delete"](keyOf(path));
      }
    }
    const parts = partsOf(changes);
    for (const [index, part] of parts.entries()) {
      const { turn, callId: call_id } = call;
      await this.#write({
        phase: END,
        turn,
        call_id,
        changes: part,
        more: index < parts.length - 1,
      });
    }
    if (goesOn) {
      const { turn, callId: call_id, plan } = call;
      const job = { files: null, covered: true, background: true };
      await this.#write({ phase: BEGIN, turn, call_id, summary: plan.summary, ...job });
    }
  }

  /**
   * The files that this command has named and an earlier one had taken away. The kernel names only what is there, so it could not name them
   * before the command. When git ignores such a file, nobody else would see that the harness has written it again, and the first content of
   * it would never come back.
   */
  async #cameBack({ plan }: PlannedCall, root: string): Promise<readonly string[]> {
    if (this.#gone.size === 0 || plan.named === undefined) return [];
    const keyOf = await this.#keysOn(root);
    // The command has ended, also when somebody has stopped it, and what it did is still to be written down.
    const { paths } = await plan.named(new AbortController().signal);
    return paths.filter((path) => this.#gone.has(keyOf(path)));
  }

  async #keysOn(root: string): Promise<KeyOf> {
    this.#keyOf ??= await keysOn(root);
    return this.#keyOf;
  }

  async #between(
    before: Tree,
    after: Tree,
    work: WorkTree,
    isSeen: (path: string) => boolean,
  ): Promise<FileChange[]> {
    const changes: FileChange[] = [];
    const kept = async (state: FileState | undefined): Promise<MaybeFile> => {
      if (state === undefined) return null;
      const content = changes.length < MAX_KEPT_FILES ? await work.content(state) : null;
      return this.#kept({ state, content });
    };
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const [was, is] = [before.get(path), after.get(path)];
      if (isSame(was ?? null, is ?? null) || !isSeen(path)) continue;
      changes.push({ path, before: await kept(was), after: await kept(is) });
    }
    return changes;
  }

  #kept(seen: Seen | null): Promise<MaybeFile> {
    return keptOf(this.#options.store, seen);
  }

  async #write(payload: Record<string, unknown>): Promise<void> {
    await this.#options.store.append({ type: "status", payload });
  }
}
