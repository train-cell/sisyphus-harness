/**
 * The shape of a run for a report of a problem (plan §15): how many turns, how long, which of our own tools and which codes. It is built from
 * a list of what may be in it: no word of the person or of a model, and no name of a file, a command, a model, a skill or a server.
 */
import type { ContractTypes } from "@harness/protocol";
import type { Call, Story, Turn } from "../work/story.ts";

type Run = Pick<
  ContractTypes["Run"],
  "state" | "state_reason" | "created_at" | "updated_at" | "contract" | "receipt"
>;

/** Our own tools. The name of any other one was given by somebody, and can be the name of a person. */
const OWN_TOOLS: ReadonlySet<string> = new Set([
  ...["read", "edit", "write", "bash", "code", "tool_search", "job", "run_status", "ask"],
  ...["past", "note", "helper", "schedule", "recall", "browser", "web"],
  ...["code_search", "code_impact", "find_references", "rename_symbol"],
]);
/** A code of ours, or a reason such as `turn_limit`. Any other text can name a file or a person. */
const CODE = /^(?:ERR_[A-Z0-9_]{1,60}|[a-z][a-z_]{0,39})$/;
/** The last turns say where it went wrong. */
const MOST_TURNS = 40;

export const codeIn = (text: string | null | undefined): string | null =>
  text != null && CODE.test(text) ? text : null;

const toolIn = (name: string): string => (OWN_TOOLS.has(name) ? name : "other");

const callShape = ({ tool, ok, code, ms }: Call) => ({
  ...{ tool: toolIn(tool), ok, ms },
  code: code === null ? null : (codeIn(code) ?? "other"),
});

const turnShape = ({ number, usage, retries, refused, was_shortened, calls }: Turn) => ({
  number,
  read: usage?.input_uncached_tokens ?? null,
  from_cache: usage?.input_cached_tokens ?? null,
  written: usage?.output_tokens ?? null,
  was_shortened,
  retries: retries.map((why) => codeIn(why) ?? "other"),
  refused: refused === null ? null : (codeIn(refused) ?? "other"),
  calls: calls.map(callShape),
});

export function shapeOf(run: Run, story: Story) {
  const { mode, caps, acceptance_checks: checks } = run.contract;
  const { setup, turns } = story;
  const outcomes = (run.receipt?.checks ?? []).map(({ outcome }) => outcome);
  return {
    state: run.state,
    reason: codeIn(run.state_reason),
    seconds: Math.max(0, Date.parse(run.updated_at) - Date.parse(run.created_at)) / 1000,
    mode,
    limits: caps,
    model:
      setup === null
        ? null
        : { is_local: setup.is_local, context_window: setup.context_window ?? null },
    // How many, because a name of them can be anything.
    given: {
      tools: setup?.tools.length ?? 0,
      tools_by_name: setup?.on_the_shelf.length ?? 0,
      skills: setup?.skills.length ?? 0,
      files_of_rules: (setup?.instructions.length ?? 0) + (setup?.own_instructions ?? 0),
      checks: checks.length,
    },
    checks: ["passed", "failed", "missing", "skipped"].map((outcome) => ({
      outcome,
      times: outcomes.filter((one) => one === outcome).length,
    })),
    near_limits: story.near_limits.map(({ limit, what, percent }) => ({ limit, what, percent })),
    stopped_by_a_limit: story.limit !== null,
    questions: story.questions.length,
    workers_before: story.takeovers,
    rounds_after_a_failed_check: story.repairs,
    helpers: story.agents.map(({ outcome }) => outcome),
    turns_in_all: turns.length,
    turns: turns.slice(-MOST_TURNS).map(turnShape),
  };
}

export type Shape = ReturnType<typeof shapeOf>;

export interface CodeSeen {
  readonly code: string;
  /** Of a tool, of a request to a model, of an answer, or of the whole run. */
  readonly of: "tool" | "request" | "answer" | "run";
  readonly times: number;
}

/** The codes of what went wrong in some runs, the most frequent first. */
export function codesOf(
  all: readonly { readonly reason: string | null; readonly story: Pick<Story, "turns"> }[],
): CodeSeen[] {
  const seen = new Map<string, { code: string; of: CodeSeen["of"]; times: number }>();
  const add = (code: string | null, of: CodeSeen["of"]) => {
    if (code === null) return;
    const name = codeIn(code) ?? "other";
    const one = seen.get(`${of} ${name}`) ?? { code: name, of, times: 0 };
    one.times += 1;
    seen.set(`${of} ${name}`, one);
  };
  for (const { reason, story } of all) {
    add(reason, "run");
    for (const { calls, retries, refused } of story.turns) {
      for (const { ok, code } of calls) if (ok === false) add(code ?? "other", "tool");
      for (const why of retries) add(why, "request");
      add(refused, "answer");
    }
  }
  return [...seen.values()].sort(
    (a, b) => b.times - a.times || a.code.localeCompare(b.code) || a.of.localeCompare(b.of),
  );
}
