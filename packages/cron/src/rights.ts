/**
 * The rights of a job, as they stand in its row (plan §13, H9). The kernel holds every run of the job to this row, beside the contract of the
 * run: what the row does not name is refused, and nobody is asked. So the row names exactly what the description of the job needs.
 */
import type { ContractTypes } from "@harness/protocol";
import type { JobBlueprint, OfferedTask } from "./blueprint.ts";

type Rights = ContractTypes["CronJob"]["permissions"];
type ToolClass = ContractTypes["ToolClass"];

/** A row names so many places at most. */
const MOST_SCOPES = 32;
const FILES: readonly ToolClass[] = ["read", "search", "edit", "write", "shell", "test", "code"];
const CHANGES: readonly ToolClass[] = ["edit", "write", "shell", "test", "code"];
const COMMANDS: readonly ToolClass[] = ["search", "shell", "test", "code"];

/** What a job needs for what it does. The network is not here: a job that reaches another computer names the host itself. */
export function rightsOf(does: JobBlueprint | OfferedTask): Rights {
  if (does.kind === "remind") return [];
  const { editable_scope } = does;
  const tool_classes: readonly ToolClass[] = does.kind === "task" ? does.tool_classes : ["shell"];
  const has = (kinds: readonly ToolClass[]) => kinds.some((kind) => tool_classes.includes(kind));
  const isChanging = does.mode === "worktree";
  // Of more places than a row can name, the contract of the run still names each one, and the kernel holds the run to both.
  const places = editable_scope.length > MOST_SCOPES ? ["."] : editable_scope;
  const wanted: [boolean, Rights[number]["permission"], string[]][] = [
    [has(FILES), "fs_read", ["."]],
    [isChanging && has(CHANGES) && places.length > 0, "fs_write", places],
    [has(COMMANDS), "process_exec", ["*"]],
    [has(["memory"]), "memory_read", ["*"]],
    [isChanging && has(["memory"]), "memory_write", ["*"]],
    [has(["session"]), "session_read", ["*"]],
    [has(["session"]), "ledger_read", ["*"]],
    [has(["agent"]), "model_call", ["*"]],
  ];
  return wanted.flatMap(([isNeeded, permission, scopes]) =>
    isNeeded ? [{ permission, scopes }] : [],
  );
}
