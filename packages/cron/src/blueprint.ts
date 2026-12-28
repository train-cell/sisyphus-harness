/**
 * What a job does, as a small document that is kept under its digest (`cron_blueprint`, plan §13 and H9). A change makes another
 * document, so a yes to one of them never covers the other.
 */
import { isAbsolute, normalize } from "node:path";
import { type ContractTypes, canonicalJson, contractSchemas, decode } from "@harness/protocol";
import { z } from "zod";
import { CronError } from "./errors.ts";

export const BLUEPRINT_FORMAT = "cron_blueprint/1";
const MAX_TEXT = 20_000;
const DAY_MINUTES = 24 * 60;
const MINUTE_MS = 60_000;

const text = z.string().min(1).max(MAX_TEXT);

const isPlainRoot = (root: string): boolean => isAbsolute(root) && normalize(root) === root;

const taskShape = z.strictObject({
  format: z.literal(BLUEPRINT_FORMAT),
  kind: z.literal("task"),
  goal: text,
  project: contractSchemas.ProjectRef.refine((project) => isPlainRoot(project.root), {
    path: ["root"],
    error: "the project folder is a full path without . or ..",
  }),
  /** Nobody is there to answer, so a job reads and plans, or it works in a worktree of its own. */
  mode: z.enum(["plan", "worktree"]),
  /** The job keeps its model, whatever else is chosen elsewhere. */
  model_profile: contractSchemas.Id,
  editable_scope: z.array(contractSchemas.ScopePath).max(4096),
  tool_classes: z.array(contractSchemas.ToolClass).max(15),
  privacy: contractSchemas.PrivacyRule,
  caps: contractSchemas.BudgetCaps,
  acceptance_checks: z.array(contractSchemas.AcceptanceCheck).min(1).max(64),
  deadline_minutes: z.int().min(1).max(DAY_MINUTES),
});

const task = taskShape.check((given) => {
  const { value } = given;
  const refuse = (path: (string | number)[], message: string) =>
    given.issues.push({ code: "custom", input: value, path, message });
  value.tool_classes.forEach((each, index) => {
    if (each === "cron") refuse(["tool_classes", index], "a job starts no other jobs");
  });
  value.acceptance_checks.forEach((check, index) => {
    if (check.kind === "person" && check.required) {
      refuse(["acceptance_checks", index], "nobody is there to check it while the job runs");
    }
  });
  if (value.mode === "plan" && value.editable_scope.length > 0) {
    refuse(["editable_scope"], "a job in plan mode changes nothing");
  }
  for (const limit of ["max_tokens", "max_cost_usd"] as const) {
    if (value.caps[limit] === undefined) refuse(["caps", limit], "a job needs this limit");
  }
});

const remind = z.strictObject({
  format: z.literal(BLUEPRINT_FORMAT),
  kind: z.literal("remind"),
  /** Sent as it is. No model runs. */
  text,
});

const shape = z.discriminatedUnion("kind", [task, remind]);

export type Blueprint = z.infer<typeof shape>;
export type TaskBlueprint = Extract<Blueprint, { kind: "task" }>;

export function parseBlueprint(value: unknown): Blueprint {
  const parsed = shape.safeParse(value);
  if (parsed.success) return parsed.data;
  const [first] = parsed.error.issues;
  const path = (first?.path ?? []).map((part) => `/${String(part)}`).join("");
  throw new CronError(
    "ERR_CRON_BLUEPRINT",
    `the description of the job is refused${path && ` at ${path}`}: ${first?.message ?? "wrong form"}`,
    path,
  );
}

/** The text that is stored. Its SHA-256 is the `blueprint_sha256` of the job. */
export const blueprintText = (blueprint: Blueprint): string => canonicalJson(blueprint);

export interface Occasion {
  readonly exec_id: string;
  /** The folder where the run works: the project itself, or its worktree. The project keeps its ID and its name. */
  readonly root: string;
  /** The commit that the job starts from, or null outside a git repository. */
  readonly baseRevision: string | null;
  readonly startedAt: Date;
}

/** The IDs come from the execution, so a second start of the same execution names the same run and not a new one. */
export const runIdOf = (execId: string): string => `run-${execId}`;
export const sessionIdOf = (execId: string): string => `sess-${execId}`;

export function contractFor(
  blueprint: TaskBlueprint,
  occasion: Occasion,
): ContractTypes["TaskContract"] {
  const limit = blueprint.deadline_minutes * MINUTE_MS;
  return decode("TaskContract", {
    run_id: runIdOf(occasion.exec_id),
    session_id: sessionIdOf(occasion.exec_id),
    project: { ...blueprint.project, root: occasion.root },
    base_revision: occasion.baseRevision,
    contract_revision: 1,
    goal: blueprint.goal,
    acceptance_checks: blueprint.acceptance_checks,
    mode: blueprint.mode,
    editable_scope: blueprint.editable_scope,
    tool_classes: blueprint.tool_classes,
    privacy: blueprint.privacy,
    caps: {
      ...blueprint.caps,
      max_wall_ms: Math.min(limit, blueprint.caps.max_wall_ms ?? limit),
    },
    deadline_utc: new Date(occasion.startedAt.getTime() + limit).toISOString(),
  });
}
