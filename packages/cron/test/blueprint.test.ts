import { decode } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import {
  type Blueprint,
  blueprintText,
  contractFor,
  parseBlueprint,
  parseJobBlueprint,
} from "../src/blueprint.ts";

const DIGEST = "ab".repeat(32);

const TASK = {
  format: "cron_blueprint/1",
  kind: "task",
  goal: "Τρέξε τα tests και γράψε μια σύντομη περίληψη.",
  project: { project_id: "proj-alpha", root: "/Users/example/alpha", display_name: "Άλφα" },
  mode: "worktree",
  model_profile: "profile-small",
  editable_scope: ["docs"],
  tool_classes: ["read", "search", "test"],
  privacy: { local_only: true, allowed_providers: [] },
  caps: { max_tokens: 200000, max_cost_usd: 0 },
  acceptance_checks: [
    {
      check_id: "check-tests",
      kind: "command",
      description: "Τα tests περνούν",
      target: "pnpm test",
      required: true,
    },
  ],
  deadline_minutes: 30,
} as const;

const refusal = (value: unknown): string => {
  try {
    parseBlueprint(value);
  } catch (error) {
    const { code, path } = error as { code: string; path: string };
    return `${code} ${path}`;
  }
  return "accepted";
};

describe("the description of a job", () => {
  it("is kept as canonical text, so that the same job has the same digest", () => {
    const { format, ...rest } = TASK;
    const turned = parseBlueprint({ ...rest, format });
    expect(blueprintText(turned)).toBe(blueprintText(parseBlueprint(TASK)));
    expect(parseBlueprint(JSON.parse(blueprintText(turned)))).toEqual(TASK);
  });

  it("is a reminder or a task", () => {
    const remind = { format: "cron_blueprint/1", kind: "remind", text: "Πάρε τηλέφωνο 📞" };
    expect(parseBlueprint(remind)).toEqual(remind);
    expect(refusal({ ...remind, text: "" })).toBe("ERR_CRON_BLUEPRINT /text");
    expect(refusal({ ...remind, goal: "x" })).toBe("ERR_CRON_BLUEPRINT ");
  });

  it.each([
    [{ format: "cron_blueprint/2" }, "/format"],
    [{ kind: "command" }, "/kind"],
    [{ goal: "" }, "/goal"],
    [{ goal: "x".repeat(20_001) }, "/goal"],
    // Nobody is there to answer.
    [{ mode: "ask" }, "/mode"],
    [{ mode: "accept_edits" }, "/mode"],
    [{ tool_classes: ["read", "cron"] }, "/tool_classes/1"],
    [{ acceptance_checks: [] }, "/acceptance_checks"],
    [
      { acceptance_checks: [{ ...TASK.acceptance_checks[0], kind: "person" }] },
      "/acceptance_checks/0",
    ],
    [{ mode: "plan" }, "/editable_scope"],
    [{ deadline_minutes: 0 }, "/deadline_minutes"],
    [{ deadline_minutes: 1441 }, "/deadline_minutes"],
    [{ deadline_minutes: 1.5 }, "/deadline_minutes"],
    // Without a limit a job could spend for ever while nobody looks.
    [{ caps: { max_cost_usd: 1 } }, "/caps/max_tokens"],
    [{ caps: { max_tokens: 5 } }, "/caps/max_cost_usd"],
    [{ project: { ...TASK.project, root: "alpha" } }, "/project/root"],
    [{ project: { ...TASK.project, root: "/Users/example/../other" } }, "/project/root"],
    [{ editable_scope: ["../other"] }, "/editable_scope/0"],
    [{ model_profile: undefined }, "/model_profile"],
    [{ token: "secret" }, ""],
  ])("refuses %j", (change, path) => {
    expect(refusal({ ...TASK, ...change })).toBe(`ERR_CRON_BLUEPRINT ${path}`);
  });

  it("may have a check that a person makes later, when it is not required", () => {
    const later = { ...TASK.acceptance_checks[0], kind: "person", required: false };
    expect(refusal({ ...TASK, acceptance_checks: [later] })).toBe("accepted");
  });

  it("refuses what is no object", () => {
    for (const value of [null, 1, "text", [], undefined]) {
      expect(refusal(value)).toMatch(/^ERR_CRON_BLUEPRINT/);
    }
  });
});

describe("the task contract of one execution", () => {
  const blueprint = parseBlueprint(TASK) as Extract<Blueprint, { kind: "task" }>;
  const contract = contractFor(blueprint, {
    exec_id: "exec-7",
    root: "/Users/example/jobs/cron-exec-7",
    baseRevision: DIGEST.slice(0, 40),
    startedAt: new Date("2026-12-23T10:00:00Z"),
  });

  it("is valid, and has the limits of the job and nothing more", () => {
    expect(decode("TaskContract", contract)).toEqual(contract);
    expect(contract).toMatchObject({
      run_id: "run-exec-7",
      session_id: "sess-exec-7",
      goal: TASK.goal,
      mode: "worktree",
      tool_classes: ["read", "search", "test"],
      caps: { max_tokens: 200000, max_cost_usd: 0, max_wall_ms: 30 * 60_000 },
      deadline_utc: "2026-12-23T10:30:00.000Z",
    });
  });

  it("names the folder where the run works, and the project keeps its ID and its name", () => {
    expect(contract.project).toEqual({ ...TASK.project, root: "/Users/example/jobs/cron-exec-7" });
  });

  it("keeps a shorter time limit", () => {
    const short = { ...blueprint, caps: { ...blueprint.caps, max_wall_ms: 1000 } };
    const at = {
      exec_id: "exec-8",
      root: TASK.project.root,
      baseRevision: null,
      startedAt: new Date(0),
    };
    expect(contractFor(short, at).caps.max_wall_ms).toBe(1000);
  });
});

describe("a command of the person", () => {
  const COMMAND = {
    ...{ format: "cron_blueprint/1", kind: "person_command", command: "git status" },
    ...{ project: TASK.project, mode: "plan", editable_scope: [], deadline_minutes: 5 },
  };
  const refused = (more: object): string => {
    try {
      parseJobBlueprint({ ...COMMAND, ...more });
    } catch (error) {
      return (error as { path: string }).path;
    }
    return "accepted";
  };

  it("is known where the job of a person is read, and nowhere where somebody else proposes or offers one", () => {
    expect(parseJobBlueprint(COMMAND)).toEqual(COMMAND);
    expect(parseJobBlueprint(TASK)).toEqual(TASK);
    expect(refusal(COMMAND)).toBe("ERR_CRON_BLUEPRINT /kind");
  });

  it.each([
    [{ command: "" }, "/command"],
    [{ command: "x".repeat(20_001) }, "/command"],
    [{ mode: "accept_edits" }, "/mode"],
    [{ editable_scope: ["docs"] }, "/editable_scope"],
    [{ deadline_minutes: 1441 }, "/deadline_minutes"],
    [{ project: { ...TASK.project, root: "/work/../alpha" } }, "/project/root"],
    // What a model would need stands in none.
    [{ model_profile: "profile-small" }, ""],
  ])("is refused with %j", (more, path) => {
    expect(refused(more)).toBe(path);
  });
});
