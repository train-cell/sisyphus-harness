/**
 * The task of the phone (plan §13, function 1, R1): a run in an isolated copy of the project, with the checks of the project, followed to its
 * end. It is the run of `harness run --detach --mode worktree`: the same checks, the same program, the same approvals. A question for the owner
 * (an approval) waits in its card, and the run goes on when the owner has said yes. What is made here is only what the phone reads.
 *
 * The run has an ID that comes from the key of the message: when the same message comes again, its run is found and followed, and no second
 * run begins. The first message of a chat begins its conversation; the next ones go on with it.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { tell } from "@harness/gateways";
import type { TaskDone, TaskPort } from "@harness/gateways/whatsapp";
import { changesIn } from "@harness/orchestrator";
import { BRAND, type ContractTypes, type KernelClient, KernelError } from "@harness/protocol";
import { readHeadInside } from "@harness/tools";
import type { Io } from "../io.ts";
import { appHomeOf } from "../kernel.ts";
import type { FileChange } from "../tui/changes.ts";
import { isUndone } from "../undone.ts";
import { besideFound } from "../work/changed.ts";
import { wantsChange } from "../work/checks.ts";
import { testsOfPhone } from "../work/folder-gate.ts";
import { branchOfCopy } from "../work/leave-copy.ts";
import { projectId } from "../work/project.ts";
import { beginRun } from "./begin.ts";
import { diffWithout, MOST_BYTES, notShown, secretNamed } from "./files.ts";

/** The most of a diff that the phone gets: a readable part, not the whole of it. */
const MOST_LINES = 40;
const MOST_CHARS = 1_500;
/** The letters of a diff that are judged for stored secrets: eight times the excerpt, so that a secret which starts in the excerpt is whole. */
const JUDGED_CHARS = 12_000;

export interface PhoneProject {
  /** The ID that the channel knows the project by. */
  readonly project_id: string;
  readonly root: string;
}

export interface PhoneTaskOptions {
  readonly io: Pick<Io, "env" | "interrupted">;
  readonly system: KernelClient;
  /** The projects that the phone may name now. The router of the channel decides which one a message means. */
  readonly projects: () => Promise<readonly PhoneProject[]>;
  /** Options of `run` that the owner chose for the gateway: mode, limits. */
  readonly words: readonly string[];
  readonly localOnly: boolean;
  /** Ends when the channel closes: the following of a run stops there, and the run goes on. */
  readonly closing: AbortSignal;
  /** How long a run may wait for a worker to take it, in milliseconds. After that the chat is told, and the run is not followed. */
  readonly beginWait?: number;
}

/** The task port of the CLI: it begins the run, follows it to its end, and reads what the phone is told. */
export function phoneTasks(options: PhoneTaskOptions): TaskPort {
  return {
    run: async ({ project_id, goal, key, session_id }) => {
      // Asked again here: the owner may have taken the project away since the message was read.
      const project = (await options.projects()).find((entry) => entry.project_id === project_id);
      if (project === undefined)
        throw new Error(`the project ${project_id} is not given to the phone`);
      // The conversation of the chat is kept by the kernel for this project's ID: the ID must be the one of its folder.
      if (projectId(project.root) !== project_id)
        throw new Error(`the project ${project_id} is not the project of its folder`);
      const run_id = runIdOf(key, session_id);
      // The message may come again: when its run is there, that run is followed, and no other one begins.
      if ((await runNamed(options.system, run_id)) === null) {
        // Whoever only asks something names no test: the run finds them by itself, and they count when it has changed something.
        const testing = wantsChange(goal)
          ? await testsOfPhone(appHomeOf(options.io.env), project.root)
          : null;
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
      // A run that no worker has taken within the bound is told to the chat as it is: the same message, sent again, finds it.
      if ((await stateWithoutWorker(options, run_id)) !== null) return NOT_BEGUN;
      return finishedRun(options, project.root, run_id);
    },
  };
}

/**
 * The ID of the run that a message begins: the same key in the same conversation is the same run, and another conversation begins its own,
 * also when its message has the same key.
 */
export function runIdOf(key: string, session_id: string): string {
  return `run-${createHash("sha256").update(`${session_id}\n${key}`).digest("hex").slice(0, 24)}`;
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
  // What only a person can judge has no program that could run it, so it is no check that "did not run".
  const persons = new Set(
    end.contract.acceptance_checks.flatMap(({ check_id, kind }) =>
      kind === "person" ? [check_id] : [],
    ),
  );
  const outcomes = (end.receipt?.checks ?? []).flatMap(({ check_id, outcome }) =>
    persons.has(check_id) ? [] : [outcome],
  );
  const count = (...names: string[]): number =>
    outcomes.filter((outcome) => names.includes(outcome)).length;
  const copy = await copyOfRun(root, end);
  let branch: TaskDone["branch"] = null;
  let diff = "";
  // Without a base revision there is nothing to compare the copy with, so no diff is told (the project had no commit).
  const base = end.contract.base_revision;
  if (copy !== null && !existsSync(copy.folder)) {
    // A copy goes with its branch when the task has changed nothing in it (`leave-copy.ts`).
    branch = { name: copy.branch, files: 0, added: 0, removed: 0 };
  } else if (copy !== null && base !== null && base !== undefined) {
    const own = await besideFound(options.system, run_id, copy.folder, base);
    const { shown, ...counts } =
      own === null ? await sinceCommit(copy.folder, base) : await ofTask(own);
    branch = { name: copy.branch, ...counts };
    // The stored secrets are taken out before the excerpt is cut: a secret that starts in the excerpt is whole in the judged letters.
    diff = excerpt(await redactedText(options.system, shown.slice(0, JUDGED_CHARS)));
  }
  return {
    state: isUndone(end) ? "undone" : end.state,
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

/** A change as the phone gets it: how large it is, and its text before anything is taken out or cut. */
interface Told {
  readonly files: number;
  readonly added: number;
  readonly removed: number;
  readonly shown: string;
}

/** The change of the copy since its commit: all of it is the work of the first task there. */
async function sinceCommit(folder: string, base: string): Promise<Told> {
  const changes = await changesIn(folder, base);
  // The tracked files whose names say a secret are left out of the diff by git; their names come from git's own list.
  const tracked = changes.files.filter((name) => !changes.added.includes(name));
  const text = await diffWithout(folder, base, tracked.filter(secretNamed));
  // git's diff leaves the text of new files out, so the first lines of each one are added here, as lines that were added.
  const shown = [
    text,
    ...(await Promise.all(changes.added.map((name) => newFileText(folder, name)))),
  ]
    .filter((part) => part !== "")
    .join("\n");
  return {
    // A file can be in both lists: the names that git knows as changed, and the new ones. Each file is counted once.
    files: new Set([...changes.files, ...changes.added]).size,
    added: linesWith(shown, "+"),
    removed: linesWith(text, "-"),
    shown,
  };
}

/** The change of a later task in the same copy, without what the earlier ones have left there. */
async function ofTask(own: readonly FileChange[]): Promise<Told> {
  const { diffText } = await import("../tui/changes.ts");
  const sum = (count: (one: FileChange) => number) => own.reduce((all, one) => all + count(one), 0);
  return {
    files: own.length,
    added: sum(({ added }) => added),
    removed: sum(({ removed }) => removed),
    shown: own
      .map((one) => (secretNamed(one.path) ? notShown(one.path) : diffText(one)))
      .join("\n"),
  };
}

/**
 * The copy of the project in which a run has worked, or null when it worked in no copy. A later task of the chat goes on in the copy of an
 * earlier one, so the name of its own run does not lead there: the contract of the run says the folder.
 */
async function copyOfRun(
  root: string,
  { contract }: ContractTypes["Run"],
): Promise<{ readonly folder: string; readonly branch: string } | null> {
  const folder = contract.project.root;
  const branch = branchOfCopy({ home: await realpath(root), folder });
  return branch === null ? null : { folder, branch };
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
async function newFileText(folder: string, name: string): Promise<string> {
  if (secretNamed(name))
    return `--- new file: ${name} (not shown: its name says it holds a secret)`;
  const bytes = await readHeadInside(folder, name, MOST_BYTES);
  if (bytes === null)
    return `--- new file: ${name} (not read: only a regular file of the copy is read)`;
  if (bytes.includes(0)) return `--- new file: ${name} (binary)`;
  const lines = bytes.toString("utf8").replace(/\n$/u, "").split("\n").slice(0, MOST_LINES);
  return [`--- new file: ${name}`, ...lines.map((line) => `+${line}`)].join("\n");
}

/** The reply for a run that no worker has taken: the chat is told, and nothing is changed. */
const NOT_BEGUN: TaskDone = {
  state: "not_begun",
  summary: "",
  checks: null,
  branch: null,
  diff: "",
  reference: "",
};

/** The states of a run that no worker has taken yet. */
const WAITING_FOR_WORKER = new Set(["accepted", "queued"]);
const LOOK_EVERY_MS = 250;
const BEGIN_WAIT_MS = 120_000;

/**
 * The state of the run while no worker has taken it, once the bound is past; null as soon as one has. The following of a run that no worker
 * takes would wait for ever, and the chat would hear nothing.
 */
async function stateWithoutWorker(
  options: PhoneTaskOptions,
  run_id: string,
): Promise<string | null> {
  const until = Date.now() + (options.beginWait ?? BEGIN_WAIT_MS);
  for (;;) {
    const { state } = await options.system.call("run.get", { run_id });
    if (!WAITING_FOR_WORKER.has(state)) return null;
    if (Date.now() >= until) return state;
    if (options.closing.aborted)
      throw new Error(`the wait for the run ${run_id} stopped with the channel; the run goes on`);
    await new Promise<void>((resolve) => setTimeout(resolve, LOOK_EVERY_MS));
  }
}

/** The text as the kernel's redactor gives it: the words of a stored secret are not in it. */
async function redactedText(system: KernelClient, text: string): Promise<string> {
  if (text === "") return text;
  const { text: clean } = await system.call("trust.redact", { text });
  return clean;
}

/** The first lines of a diff, within a size that a message can carry. */
function excerpt(diff: string): string {
  const lines = diff.split("\n").slice(0, MOST_LINES).join("\n");
  return lines.length <= MOST_CHARS ? lines : `${lines.slice(0, MOST_CHARS)}…`;
}
