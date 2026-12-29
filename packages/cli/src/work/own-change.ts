/**
 * Whether a run itself has changed files of its project (D219). The checks of a run that was only asked something are left out, so what the
 * person had changed before must not count as its work.
 */
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { type GitRunner, readGit } from "@harness/context";
import type { TaskContract, ToolHost, Undone } from "@harness/runtime";
import { ANSWER_MISSING } from "@harness/runtime/ends";
import { wantsChange } from "./checks.ts";
import { withoutMark } from "./reply.ts";

interface State {
  readonly head: string | null;
  /** Each file with changes in no commit, and a mark that is another one when it was written since. */
  readonly files: ReadonlyMap<string, string>;
}

const AT_ONCE = 32;

export class OwnChange {
  readonly #root: string;
  /** The commit that the project was at when the run was asked for. */
  readonly #base: string | null;
  readonly #git: GitRunner;
  /** Somebody was at work on this run before, and nobody knows what the project was then. */
  readonly #isTakenOver: boolean;
  /** The project before the first call that can change something. Null: there was no such call. */
  #before: Promise<State | null> | null = null;

  constructor(
    { project, base_revision }: Pick<TaskContract, "project" | "base_revision">,
    git: GitRunner,
    { isTakenOver }: { readonly isTakenOver: boolean },
  ) {
    this.#root = project.root;
    this.#base = base_revision;
    this.#git = git;
    this.#isTakenOver = isTakenOver;
  }

  /** Something that can change files has run, so a file that git ignores can be the work of this run. */
  get mayHaveWritten(): boolean {
    return this.#isTakenOver || this.#before !== null;
  }

  /** From here on the run can change something. The first time counts. */
  async begins(): Promise<void> {
    if (this.#isTakenOver) return;
    // A look that fails says nothing about the project, and the last one says so when it is needed.
    this.#before ??= stateOf(this.#root, this.#git).catch(() => null); // intentionally ignored: then whatever is there counts as changed
    await this.#before;
  }

  /** The same tools. Before the first one that can change something the project is looked at. */
  around(host: ToolHost): ToolHost {
    return {
      tools: host.tools,
      plan: (call, signal) => host.plan(call, signal),
      run: async (call, signal) => {
        if (call.tool.changes) await this.begins();
        return host.run(call, signal);
      },
      ...(host.probe === undefined
        ? {}
        : {
            probe: (effect, signal) => host.probe?.(effect, signal) ?? Promise.resolve("unknown"),
          }),
    };
  }

  async has(): Promise<boolean> {
    if (this.#before === null && !this.#isTakenOver) return false;
    const [before, now] = [await this.#before, await stateOf(this.#root, this.#git)];
    // Without git nobody can say it, so the checks of the run count.
    if (now === null) return true;
    // What is in a commit since the run began stands in no list of changed files.
    if (before === null)
      return now.files.size > 0 || (this.#base !== null && now.head !== this.#base);
    if (now.head !== before.head || now.files.size !== before.files.size) return true;
    return [...now.files].some(([path, mark]) => before.files.get(path) !== mark);
  }
}

/**
 * Whether a run that nothing has failed in was there to change something, and did not because nobody answered its questions. Whatever its model
 * says then, no place may call that a success (H12, D290). A check that has passed proves the opposite.
 */
export const undoneBy =
  (
    { mode, goal }: Pick<TaskContract, "mode" | "goal">,
    unanswered: () => number,
    changed: Pick<OwnChange, "has">,
  ): Undone =>
  async (checks) => {
    if (unanswered() === 0 || mode === "plan" || !wantsChange(withoutMark(goal))) return null;
    if (checks.some(({ outcome }) => outcome === "passed")) return null;
    return (await changed.has()) ? null : ANSWER_MISSING;
  };

async function stateOf(root: string, git: GitRunner): Promise<State | null> {
  const state = await readGit(git);
  if (state === null) return null;
  const files = new Map<string, string>();
  for (let at = 0; at < state.changed.length; at += AT_ONCE) {
    const some = state.changed.slice(at, at + AT_ONCE);
    const marks = await Promise.all(some.map((path) => markOf(join(root, path))));
    for (const [index, path] of some.entries()) files.set(path, marks[index] ?? "");
  }
  return { head: state.head, files };
}

const markOf = (path: string): Promise<string> =>
  lstat(path, { bigint: true }).then(
    ({ ino, size, mode, mtimeNs, ctimeNs }) => [ino, size, mode, mtimeNs, ctimeNs].join(" "),
    () => "gone",
  );
