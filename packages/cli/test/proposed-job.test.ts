/**
 * What a person reads about a job that a run proposes, before the yes (plan H9): the whole task and not only its beginning, how often it comes,
 * what one time may cost, and the commands that it starts at its end. The question here has the form in which the kernel keeps it.
 */
import type { ApprovalQuestion } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { questionText } from "../src/show/question.ts";
import { rowsOfJob } from "../src/tui/question.ts";
import { plainLook } from "./support/terminal.ts";

const GOAL = Array.from({ length: 800 }, (_, at) => `λέξη${at}`).join(" ");
const TASK = {
  ...{ format: "cron_blueprint/1", kind: "task", goal: GOAL, mode: "worktree" },
  project: { project_id: "demo", root: "/Users/example/demo", display_name: "Δοκιμή" },
  ...{ model_profile: "route-1", editable_scope: ["src"], tool_classes: ["read", "write"] },
  privacy: { local_only: false, allowed_providers: ["elsewhere"] },
  caps: { max_tokens: 60_000, max_cost_usd: 0.5, max_turns: 12 },
  acceptance_checks: [
    { check_id: "t", kind: "command", description: "d", target: "pnpm test", required: true },
    { check_id: "p", kind: "person", description: "d", target: "answer", required: false },
  ],
  deadline_minutes: 90,
};
const question = (does: object, more: object = {}): ApprovalQuestion =>
  ({
    short_code: "ABCD-EFGH",
    owner_devices: [],
    approval: {
      ...{ approval_id: "ap-1", kind: "tool_exec", summary: "New job", base_revision: null },
      ...{ scopes: ["cron_proposal", "fs_read: ."], expires_at_utc: "2026-12-26T10:00:00.000Z" },
      ...{ issuer: { kind: "system", id: "kernel" }, decision_revision: 0 },
      payload: {
        run_id: "run-1",
        does,
        job: {
          ...{ name: "Morning news", timezone: "Europe/Athens", missed_run_policy: "run_once" },
          trigger: { kind: "cron_expression", expression: "*/5 * * * *" },
          permissions: [{ permission: "fs_read", scopes: ["."] }],
          ...more,
        },
      },
    },
  }) as unknown as ApprovalQuestion;
const seen = (one: ApprovalQuestion) => questionText(one, plainLook()).replace(/\s+/g, " ");

describe("the question about a proposed job", () => {
  it("shows the whole task, how often it comes, and what one time may take", () => {
    const text = seen(question(TASK));
    expect(text).toContain(GOAL);
    expect(text).toContain(
      "one time At most: 60,000 tokens, $0.50, 90 minutes, 12 answers of the model",
    );
    expect(text).toContain("every 5 minutes");
    expect(text).toContain("checks pnpm test data");
    expect(text).toContain("leave this computer");
    expect(text).toContain("asked by run run-1");
  });

  it("says the same on the screen, with every sign that nobody would see", () => {
    const rows = rowsOfJob(question({ ...TASK, goal: `${GOAL}\u202e` }), "en", {
      ...{ now: Date.parse("2026-12-26T09:00:00.000Z"), isClose: false },
    });
    const of = (name: string) => rows.find((row) => row.name === name)?.text;
    expect(of("task")).toBe(`${GOAL}‹U+202E›`);
    expect(of("one time")).toContain("$0.50");
    expect(of("ends")).toContain("in 1 h");
    expect(of("record")).toBeUndefined();
  });

  it("of a text only says the text, and one that cannot be read says what is wrong with it", () => {
    const remind = { format: "cron_blueprint/1", kind: "remind", text: GOAL };
    const text = seen(question(remind));
    expect(text).toContain(`sends ${GOAL}`);
    expect(text).not.toContain("one time");
    expect(seen(question({ ...TASK, mode: "accept_edits" }))).toContain("problem");
  });
});
