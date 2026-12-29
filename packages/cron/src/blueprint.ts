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

const projectOfJob = contractSchemas.ProjectRef.refine((project) => isPlainRoot(project.root), {
  path: ["root"],
  error: "the project folder is a full path without . or ..",
});

const taskShape = z.strictObject({
  format: z.literal(BLUEPRINT_FORMAT),
  kind: z.literal("task"),
  goal: text,
  project: projectOfJob,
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
  const refuse = refusing(given);
  refuseRights(value, refuse);
  value.acceptance_checks.forEach((check, index) => {
    if (check.kind === "person" && check.required) {
      refuse(["acceptance_checks", index], "nobody is there to check it while the job runs");
    }
  });
  for (const limit of ["max_tokens", "max_cost_usd"] as const) {
    if (value.caps[limit] === undefined) refuse(["caps", limit], "a job needs this limit");
  }
});

type Refuse = (path: (string | number)[], message: string) => void;

const refusing =
  ({ value, issues }: z.core.ParsePayload<unknown>): Refuse =>
  (path, message) =>
    issues.push({ code: "custom", input: value, path, message });

/** What no job may, whoever has written it down. */
function refuseRights(
  {
    mode,
    editable_scope,
    tool_classes,
  }: Pick<z.infer<typeof taskShape>, "mode" | "editable_scope" | "tool_classes">,
  refuse: Refuse,
): void {
  tool_classes.forEach((each, index) => {
    if (each === "cron") refuse(["tool_classes", index], "a job starts no other jobs");
  });
  if (mode === "plan" && editable_scope.length > 0) {
    refuse(["editable_scope"], "a job in plan mode changes nothing");
  }
}

/**
 * A job that the harness offers because its person asks for the same work again and again (`python/harness_evolve/grow/job.py`). It says what,
 * when and with which rights. The folder of the project, the model and the checks are not in it: they are chosen on this computer when the
 * person takes it, and only then it is a description of a job.
 */
export const OFFER_FORMAT = "cron_offer/1";

const offeredTask = taskShape
  .omit({ project: true, model_profile: true, acceptance_checks: true })
  .extend({
    format: z.literal(OFFER_FORMAT),
    project_id: contractSchemas.Id,
    when: z.strictObject({ expression: z.string().max(256), timezone: z.string().max(64) }),
  })
  .check((given) => refuseRights(given.value, refusing(given)));

export type OfferedTask = z.infer<typeof offeredTask>;
export const parseOfferedTask = (value: unknown): OfferedTask => read(offeredTask, value);

const remind = z.strictObject({
  format: z.literal(BLUEPRINT_FORMAT),
  kind: z.literal("remind"),
  /** Sent as it is. No model runs. */
  text,
});

/**
 * One command of the person, as it stood before their yes. No model runs, and none may ask for such a job: `parseBlueprint`, which reads what a
 * model proposes and what a part of the store offers, does not know it, and neither does the kernel in a proposal.
 */
const personCommand = z
  .strictObject({
    format: z.literal(BLUEPRINT_FORMAT),
    kind: z.literal("person_command"),
    /** One line for the shell. */
    command: text,
    project: projectOfJob,
    mode: z.enum(["plan", "worktree"]),
    editable_scope: z.array(contractSchemas.ScopePath).max(4096),
    deadline_minutes: z.int().min(1).max(DAY_MINUTES),
  })
  .check(({ value, issues }) => {
    if (value.mode !== "plan" || value.editable_scope.length === 0) return;
    const message = "a job in plan mode changes nothing";
    issues.push({ code: "custom", input: value, path: ["editable_scope"], message });
  });

const shape = z.discriminatedUnion("kind", [task, remind]);
const jobShape = z.discriminatedUnion("kind", [task, remind, personCommand]);

export type Blueprint = z.infer<typeof shape>;
export type TaskBlueprint = Extract<Blueprint, { kind: "task" }>;
export type CommandBlueprint = z.infer<typeof personCommand>;
/** What a job that a person has made can do. A `Blueprint` is what anybody else may propose or offer. */
export type JobBlueprint = Blueprint | CommandBlueprint;
/** What a worker does in a run of its own. */
export type WorkBlueprint = TaskBlueprint | CommandBlueprint;

/** The model of a run that asks none: a command of the person. No profile of a model has this name. */
export const NO_MODEL = "none";

export const parseBlueprint = (value: unknown): Blueprint => read(shape, value);
export const parseJobBlueprint = (value: unknown): JobBlueprint => read(jobShape, value);

function read<T>(by: z.ZodType<T>, value: unknown): T {
  const parsed = by.safeParse(value);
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
export const blueprintText = (blueprint: JobBlueprint): string => canonicalJson(blueprint);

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
  blueprint: WorkBlueprint,
  occasion: Occasion,
): ContractTypes["TaskContract"] {
  const limit = blueprint.deadline_minutes * MINUTE_MS;
  return decode("TaskContract", {
    run_id: runIdOf(occasion.exec_id),
    session_id: sessionIdOf(occasion.exec_id),
    project: { ...blueprint.project, root: occasion.root },
    base_revision: occasion.baseRevision,
    contract_revision: 1,
    ...(blueprint.kind === "task" ? taskPart(blueprint, limit) : commandPart(blueprint, limit)),
    mode: blueprint.mode,
    editable_scope: blueprint.editable_scope,
    deadline_utc: new Date(occasion.startedAt.getTime() + limit).toISOString(),
  });
}

const taskPart = (task: TaskBlueprint, limit: number) => ({
  goal: task.goal,
  acceptance_checks: task.acceptance_checks,
  tool_classes: task.tool_classes,
  privacy: task.privacy,
  caps: { ...task.caps, max_wall_ms: Math.min(limit, task.caps.max_wall_ms ?? limit) },
});

/**
 * The form of a command that the person types with `!` (`commandContract` and `isCommandRun` of the runtime, `commandGoal` of the CLI), so that
 * whoever counts the work of a model passes it over. packages/cli/test/cron-command.test.ts holds both to one form.
 */
const commandPart = ({ command }: CommandBlueprint, limit: number) => ({
  goal: `! ${command}`,
  acceptance_checks: [
    {
      ...{ check_id: "person", kind: "person", target: "command", required: true },
      description: "the person has this command run at its times",
    },
  ],
  tool_classes: ["shell"],
  privacy: { local_only: true, allowed_providers: [] },
  caps: { max_wall_ms: limit },
});
