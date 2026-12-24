/** The contract of a run: the goal in the words of the person, what may change, what proves it and what it may use (plan H4). */
import type { ContractTypes } from "@harness/protocol";
import type { AcceptanceCheck, TaskContract } from "@harness/runtime";
import { type Given, textOf } from "../arguments.ts";
import { UsageError } from "../errors.ts";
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
    goal: parts.goal,
    acceptance_checks: [...parts.checks],
    mode,
    editable_scope: changes ? (scope.length === 0 ? ["."] : [...scope]) : [],
    tool_classes: [
      "read",
      "search",
      "session",
      "shell",
      "code",
      ...(changes ? (["edit", "write", "test"] as const) : []),
      ...(parts.hasServers === true ? (["mcp"] as const) : []),
    ],
    privacy: parts.privacy,
    caps: { ...parts.caps },
  };
}
