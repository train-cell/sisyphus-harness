/** The contract of a run: the goal in the words of the person, what may change, what proves it and what it may use (plan H4). */
import type { ContractTypes } from "@harness/protocol";
import type { AcceptanceCheck, TaskContract } from "@harness/runtime";
import { type Given, textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import { taskGoal } from "../runs.ts";
import type { Caps } from "./budget.ts";
import type { FoundProject } from "./project.ts";

export type Mode = Extract<ContractTypes["RunMode"], "ask" | "plan" | "worktree" | "accept_edits">;

/** What a person writes. The contract has another spelling for one of them. */
const MODES: Readonly<Record<string, Mode>> = {
  ask: "ask",
  plan: "plan",
  worktree: "worktree",
  "accept-edits": "accept_edits",
};

export const MODE_HELP = `  --mode MODE       ask           every change is asked about first (this is what you get without --mode)
                    plan          nothing is changed, you get a plan
                    accept-edits  files of the project are changed without a question
                    worktree      the same in a copy of its own, on a branch of its own`;

export function modeOf(given: Given): Mode {
  const typed = textOf(given, "mode") ?? "ask";
  const mode = Object.hasOwn(MODES, typed) ? MODES[typed] : undefined;
  if (mode === undefined)
    throw new UsageError(`--mode is ${Object.keys(MODES).join(", ")}, not "${typed}"`);
  return mode;
}

/** As a person types it. */
export const typedMode = (mode: Mode): string => mode.replaceAll("_", "-");

type Kind = TaskContract["tool_classes"][number];

/** The tools that stand in every run, with the kind of right that each one needs. */
export const TOOL_KINDS: Readonly<Record<string, Kind>> = {
  read: "read",
  edit: "edit",
  write: "write",
  bash: "shell",
  search: "search",
};

export const TOOLS_HELP = `  --tools LIST        only these tools: ${Object.keys(TOOL_KINDS).join(", ")}, for example read,bash. With none the model only answers`;

/** What `--tools` allows, or undefined without it. */
export function kindsOf(given: Given): readonly Kind[] | undefined {
  const typed = textOf(given, "tools");
  if (typed === undefined) return undefined;
  if (typed === "none") return [];
  return typed.split(",").map((name) => {
    const kind = Object.hasOwn(TOOL_KINDS, name) ? TOOL_KINDS[name] : undefined;
    if (kind !== undefined) return kind;
    const known = Object.keys(TOOL_KINDS).join(", ");
    throw new UsageError(`--tools is none, or a list of ${known}, not "${typed}"`);
  });
}

const MAX_GOAL = 100_000;

export function goalIn(text: string): string {
  const goal = text.toWellFormed().trim();
  if (goal === "") throw new UsageError("the goal is empty. Say in your own words what you want");
  if ([...goal].length > MAX_GOAL) {
    throw new UsageError(
      "the goal is too long. Put the text into a file of the project and name it",
    );
  }
  return goal;
}

export interface ContractParts {
  readonly runId: string;
  readonly sessionId: string;
  readonly project: FoundProject;
  readonly goal: string;
  readonly mode: Mode;
  readonly checks: readonly AcceptanceCheck[];
  readonly privacy: ContractTypes["PrivacyRule"];
  readonly caps: Caps;
  /** Paths below the project that may change. All of it when nobody has said less. */
  readonly scope?: readonly string[];
  readonly hasServers?: boolean;
  /** Whether the run may propose a job to the person (`schedule`). Never for the work of a job. */
  readonly mayPropose?: boolean;
  /** The switch of the browser is on, and this is a run of a person. A plan never has it. */
  readonly hasBrowser?: boolean;
  /** Only tools of these kinds. Absent: all that the mode allows. */
  readonly kinds?: readonly Kind[] | undefined;
}

/** The kinds of tools that a run of this mode has. `kinds` leaves out what is not in it. */
export function classesFor(
  mode: Mode,
  {
    hasServers = false,
    hasBrowser = false,
    mayPropose = false,
    kinds,
  }: Pick<ContractParts, "hasServers" | "hasBrowser" | "mayPropose" | "kinds">,
): Kind[] {
  const changes = mode !== "plan";
  const classes: readonly Kind[] = [
    "read",
    "search",
    "session",
    "memory",
    "shell",
    "code",
    "agent",
    ...(changes ? (["edit", "write", "test"] as const) : []),
    ...(changes && hasBrowser ? (["browser"] as const) : []),
    ...(hasServers ? (["mcp"] as const) : []),
    ...(changes && mayPropose ? (["cron"] as const) : []),
  ];
  // The checks at the end are no tool of the model, so their kind stays.
  return classes.filter((kind) => kinds === undefined || kind === "test" || kinds.includes(kind));
}

export function contractOf(parts: ContractParts): TaskContract {
  const { project, mode, scope = [] } = parts;
  const changes = mode !== "plan";
  return {
    run_id: parts.runId,
    session_id: parts.sessionId,
    project: project.ref,
    base_revision: project.base,
    contract_revision: 1,
    goal: taskGoal(parts.goal),
    acceptance_checks: [...parts.checks],
    mode,
    editable_scope: changes ? (scope.length === 0 ? ["."] : [...scope]) : [],
    tool_classes: classesFor(mode, parts),
    privacy: parts.privacy,
    caps: { ...parts.caps },
  };
}
