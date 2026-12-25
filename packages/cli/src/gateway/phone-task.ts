/**
 * The task of the phone (plan §13, function 1, R1): a run in an isolated copy of the project, with the checks of the project, followed to its
 * end. It is the run of `harness run --detach --mode worktree`: the same checks, the same program, the same approvals. A question for the owner
 * (an approval) waits in its card, and the run goes on when the owner has said yes. What is made here is only what the phone reads.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type TaskDone, type TaskPort, tell } from "@harness/gateways";
import { changesIn } from "@harness/orchestrator";
import { BRAND, type ContractTypes, type KernelClient } from "@harness/protocol";
import type { Io } from "../io.ts";
import { shortId } from "../runs.ts";
import { testCommandOf } from "../work/checks.ts";
import { beginRun } from "./begin.ts";

/** The most of a diff that the phone gets: a readable part, not the whole of it. */
const MOST_LINES = 40;
const MOST_CHARS = 1_500;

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
}

/** The task port of the CLI: it begins the run, follows it to its end, and reads what the phone is told. */
export function phoneTasks(options: PhoneTaskOptions): TaskPort {
  return {
    run: async ({ project_id, goal }) => {
      const project = options.projects.find((entry) => entry.project_id === project_id);
      if (project === undefined)
        throw new Error(`the project ${project_id} is not given to the phone`);
      const testing = await testCommandOf(project.root);
      const checks = testing === null ? [] : ["--check", testing];
      const begun = await beginRun(
        { io: options.io, root: project.root, words: options.words, localOnly: options.localOnly },
        ["--mode", "worktree", ...checks],
        goal,
      );
      return finishedRun(options, project.root, begun.run_id);
    },
  };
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
  for await (const told of tell(options.system, run_id, new AbortController().signal)) {
    if (told.kind === "text") {
      if (told.isNew || pieces.length === 0) pieces.push(told.text);
      else pieces[pieces.length - 1] += told.text;
    } else if (told.kind === "end") {
      end = told.run;
    }
  }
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

/** A new file as a diff reads it: its name, and its first lines, each one marked as added. A binary file is only named. */
function newFileText(folder: string, name: string): string {
  const body = readFileSync(join(folder, name), "utf8");
  if (body.includes("\u0000")) return `--- new file: ${name} (binary)`;
  const lines = body.replace(/\n$/u, "").split("\n").slice(0, MOST_LINES);
  return [`--- new file: ${name}`, ...lines.map((line) => `+${line}`)].join("\n");
}

/** The first lines of a diff, within a size that a message can carry. */
function excerpt(diff: string): string {
  const lines = diff.split("\n").slice(0, MOST_LINES).join("\n");
  return lines.length <= MOST_CHARS ? lines : `${lines.slice(0, MOST_CHARS)}…`;
}
