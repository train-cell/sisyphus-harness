/**
 * The task of the phone (plan §13, function 1, R1): a run in an isolated copy of the project, with the checks of the project, followed to its
 * end. It is the run of `harness run --detach --mode worktree`: the same checks, the same program, the same approvals. A question for the owner
 * (an approval) waits in its card, and the run goes on when the owner has said yes. What is made here is only what the phone reads.
 *
 * The run has an ID that comes from the key of the message: when the same message comes again, its run is found and followed, and no second
 * run begins. The first message of a chat begins its conversation; the next ones go on with it.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { type TaskDone, type TaskPort, tell } from "@harness/gateways";
import { changesIn } from "@harness/orchestrator";
import { BRAND, type ContractTypes, type KernelClient, KernelError } from "@harness/protocol";
import type { Io } from "../io.ts";
import { shortId } from "../runs.ts";
import { testCommandOf } from "../work/checks.ts";
import { projectId } from "../work/project.ts";
import { beginRun } from "./begin.ts";

/** The most of a diff that the phone gets: a readable part, not the whole of it. */
const MOST_LINES = 40;
const MOST_CHARS = 1_500;
/** The most bytes of a new file that are read for the diff: the first of them, and no more. */
const MOST_BYTES = 8 * 1024;

export interface PhoneProject {
  /** The ID that the channel knows the project by. */
  readonly project_id: string;
  readonly root: string;
}

export interface PhoneTaskOptions {
  readonly io: Pick<Io, "env" | "interrupted">;
  readonly system: KernelClient;
  /** The projects the phone may name. The router of the channel decides which one a message means. */
  readonly projects: readonly PhoneProject[];
  /** Options of `run` that the owner chose for the gateway: mode, limits. */
  readonly words: readonly string[];
  readonly localOnly: boolean;
  /** Ends when the channel closes: the following of a run stops there, and the run goes on. */
  readonly closing: AbortSignal;
}

/** The task port of the CLI: it begins the run, follows it to its end, and reads what the phone is told. */
export function phoneTasks(options: PhoneTaskOptions): TaskPort {
  return {
    run: async ({ project_id, goal, key, session_id }) => {
      const project = options.projects.find((entry) => entry.project_id === project_id);
      if (project === undefined)
        throw new Error(`the project ${project_id} is not given to the phone`);
      // The conversation of the chat is kept by the kernel for this project's ID: the ID must be the one of its folder.
      if (projectId(project.root) !== project_id)
        throw new Error(`the project ${project_id} is not the project of its folder`);
      const run_id = runIdOf(key);
      // The message may come again: when its run is there, that run is followed, and no other one begins.
      if ((await runNamed(options.system, run_id)) === null) {
        const testing = await testCommandOf(project.root);
        const checks = testing === null ? [] : ["--check", testing];
        // The first message of a chat has a conversation with no run yet: the run begins it. The next ones go on with it.
        const { runs } = await options.system.call("run.list", { session_id, limit: 1 });
        const goesOn = runs.length > 0 ? ["--session", session_id] : [];
        await beginRun(
          {
            io: options.io,
            root: project.root,
            words: options.words,
            localOnly: options.localOnly,
          },
          ["--mode", "worktree", ...checks, ...goesOn],
          goal,
          undefined,
          { run_id, session_id },
        );
      }
      return finishedRun(options, project.root, run_id);
    },
  };
}

/** The ID of the run that a message begins: the same key, the same run, and no other. */
export function runIdOf(key: string): string {
  return `run-${createHash("sha256").update(key).digest("hex").slice(0, 24)}`;
}

/** The run with this ID, or null when the kernel has none. Any other failure goes to the caller. */
async function runNamed(
  system: KernelClient,
  run_id: string,
): Promise<ContractTypes["Run"] | null> {
  try {
    return await system.call("run.get", { run_id });
  } catch (error) {
    if (error instanceof KernelError && error.code === "ERR_NOT_FOUND") return null;
    throw error;
  }
}

/** Follows the run to its end: the last words of the model, then what the kernel says about checks, the copy and the diff. */
async function finishedRun(
  options: PhoneTaskOptions,
  root: string,
  run_id: string,
): Promise<TaskDone> {
  const pieces: string[] = [];
  let end: ContractTypes["Run"] | undefined;
  // A question of the kernel is not an end: the generator goes on, and the run goes on when the owner has answered its card.
  for await (const told of tell(options.system, run_id, options.closing)) {
    if (told.kind === "text") {
      if (told.isNew || pieces.length === 0) pieces.push(told.text);
      else pieces[pieces.length - 1] += told.text;
    } else if (told.kind === "end") {
      end = told.run;
    }
  }
  if (end === undefined && options.closing.aborted)
    throw new Error(`the following of the run ${run_id} stopped with the channel; the run goes on`);
  if (end === undefined) throw new Error(`the run ${run_id} ended without a result`);
  const receipt = end.receipt;
  const outcomes = (receipt?.checks ?? []).map((check) => check.outcome);
  const count = (...names: string[]): number =>
    outcomes.filter((outcome) => names.includes(outcome)).length;
  const copy = copyNameOf(root, run_id);
  let branch: TaskDone["branch"] = null;
  let diff = "";
  // Without a base revision there is nothing to compare the copy with, so no diff is told (the project had no commit).
  const base = end.contract.base_revision;
  if (base !== null && base !== undefined && existsSync(copy.folder)) {
    const changes = await changesIn(copy.folder, base);
    // git's diff leaves the text of new files out, so the first lines of each one are added here, as lines that were added.
    const shown = [changes.diff, ...changes.added.map((name) => newFileText(copy.folder, name))]
      .filter((part) => part !== "")
      .join("\n");
    branch = {
      name: copy.branch,
      // A file can be in both lists: the names that git knows as changed, and the new ones. Each file is counted once.
      files: new Set([...changes.files, ...changes.added]).size,
      added: linesWith(shown, "+"),
      removed: linesWith(changes.diff, "-"),
    };
    diff = excerpt(shown);
  }
  return {
    state: end.state,
    summary: (pieces.at(-1) ?? "").trim(),
    checks:
      outcomes.length === 0
        ? null
        : {
            passed: count("passed"),
            failed: count("failed"),
            missing: count("missing", "skipped"),
          },
    branch,
    diff,
    reference: `${BRAND.command} review ${run_id}`,
  };
}

/** The copy of a run: a folder beside the project and a branch of its own, both named by the run (the same names as `copyFor`). */
function copyNameOf(root: string, run_id: string): { folder: string; branch: string } {
  const name = shortId({ run_id });
  return { folder: `${root}-${BRAND.command}/${name}`, branch: `${BRAND.command}/${name}` };
}

/** The lines of a diff that begin with `sign`, without the headers of the files. */
function linesWith(diff: string, sign: "+" | "-"): number {
  return diff
    .split("\n")
    .filter((line) => line.startsWith(sign) && !line.startsWith(`${sign}${sign}${sign}`)).length;
}

/**
 * A new file as a diff reads it: its name, and its first lines, each one marked as added. A binary file is only named. A link, a pipe, a
 * device or a file outside the copy is not read at all: it is named, and the name says that it was not read.
 */
function newFileText(folder: string, name: string): string {
  const bytes = readInside(folder, name);
  if (bytes === null)
    return `--- new file: ${name} (not read: only a regular file of the copy is read)`;
  if (bytes.includes(0)) return `--- new file: ${name} (binary)`;
  const lines = bytes.toString("utf8").replace(/\n$/u, "").split("\n").slice(0, MOST_LINES);
  return [`--- new file: ${name}`, ...lines.map((line) => `+${line}`)].join("\n");
}

/**
 * The first bytes of a file of the copy, when the file is one. It is reached through folders of the copy only, and a link, a pipe or a device
 * is never opened: each is refused by what it is, before any read. A file that changes its kind between the check and the open is refused too.
 */
function readInside(folder: string, name: string): Buffer | null {
  const place = join(folder, name);
  try {
    const home = realpathSync(folder);
    const parent = realpathSync(dirname(place));
    if (parent !== home && !parent.startsWith(`${home}${sep}`)) return null;
    const before = lstatSync(place);
    if (!before.isFile()) return null;
    const fd = openSync(place, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev) return null;
      const bytes = Buffer.alloc(Math.min(opened.size, MOST_BYTES));
      const got = readSync(fd, bytes, 0, bytes.length, 0);
      return bytes.subarray(0, got);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    // A name that is gone, or a link (the open refuses it), is not a file of the copy.
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP") return null;
    throw error;
  }
}

/** The first lines of a diff, within a size that a message can carry. */
function excerpt(diff: string): string {
  const lines = diff.split("\n").slice(0, MOST_LINES).join("\n");
  return lines.length <= MOST_CHARS ? lines : `${lines.slice(0, MOST_CHARS)}…`;
}
