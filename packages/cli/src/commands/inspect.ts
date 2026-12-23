/** `inspect RUN` and `explain RUN`: what a run did turn by turn, and why it cost what it cost (plan H12). Both only read. */
import type { ContractTypes, JsonValue, KernelClient, MethodResults } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { findRun } from "../runs.ts";
import { contextText, storyText, turnText } from "../show/story.ts";
import { whyText } from "../show/why.ts";
import { type Story, storyOf } from "../work/story.ts";

type Run = ContractTypes["Run"];
type Snapshot = MethodResults["ledger.get_turn_snapshots"];

export interface Told {
  readonly run: Run;
  readonly story: Story;
  /** The session from which this conversation was forked. */
  readonly forked_from: { readonly session_id: string; readonly turn: number } | null;
}

export interface TurnContext {
  /** Tokens in each part of the context, as the kernel counted them. */
  readonly tokens: JsonValue;
  readonly branch: string | null;
  readonly commit: string | null;
  readonly changed_files: number;
  readonly messages: number;
  readonly hooks: JsonValue;
  readonly compaction: JsonValue | null;
}

export const inspect: Command = {
  name: "inspect",
  places: ["RUN"],
  options: { turn: { type: "string" } },
  summary: "what a run did, turn by turn",
  help: `RUN is an ID, the beginning of one, or "last".
  --turn N        one turn: its calls and what the model had before it`,
  async run(invocation) {
    const { given, output, look } = invocation;
    const { told, system } = await read(invocation);
    const number = numberOf(given, "turn");
    if (number === undefined) {
      output.result(plain(told), () => storyText(told, look));
      return EXIT.success;
    }
    const turn = told.story.turns.find((one) => one.number === number);
    if (turn === undefined) {
      const last = told.story.turns.at(-1)?.number;
      throw new UsageError(
        last === undefined ? "this run has no turn yet" : `this run has the turns 1 to ${last}`,
      );
    }
    const context = await contextOf(system, told, number);
    output.result({ run_id: told.run.run_id, turn, context }, () =>
      [turnText(turn, look), contextText(context, look)].join("\n\n"),
    );
    return EXIT.success;
  },
};

export const explain: Command = {
  name: "explain",
  places: ["RUN"],
  options: {},
  summary: "why a run went as it did: its model, its context, its limits and what it left out",
  help: `RUN is an ID, the beginning of one, or "last".`,
  async run(invocation): Promise<ExitCode> {
    const { output, look } = invocation;
    const { told, system } = await read(invocation);
    const last = told.story.turns.at(-1);
    const context = last === undefined ? null : await contextOf(system, told, last.number);
    output.result({ ...plain(told), last_context: context }, () => whyText(told, context, look));
    return EXIT.success;
  },
};

async function read({ given, kernel }: Invocation): Promise<{ told: Told; system: KernelClient }> {
  const system = await kernel.system();
  const run_id = await findRun(system, given.places[0] ?? "");
  const run = await system.call("run.get", { run_id });
  const story = await storyOf(system, run_id);
  const session = await system.call("ledger.session_get", { session_id: run.session_id });
  const { parent_session_id: parent, forked_from_turn: turn } = session;
  const forked_from = parent === null ? null : { session_id: parent, turn: turn ?? 0 };
  return { told: { run, story, forked_from }, system };
}

const plain = ({ run, story, forked_from }: Told) => ({
  run_id: run.run_id,
  session_id: run.session_id,
  parent_run_id: run.parent_run_id ?? null,
  forked_from,
  state: run.state,
  state_reason: run.state_reason ?? null,
  caps: run.contract.caps,
  usage: run.receipt?.usage ?? null,
  ...story,
});

/** What the model had before a turn. Null when nothing was kept of it. */
async function contextOf(
  system: KernelClient,
  { run, story }: Told,
  turn: number,
): Promise<TurnContext | null> {
  let kept: Snapshot;
  try {
    kept = await system.call("ledger.get_turn_snapshots", {
      session_id: run.session_id,
      turn_index: (story.follows?.turn ?? 0) + turn,
    });
  } catch (error) {
    if (codeOf(error) === "ERR_NOT_FOUND") return null;
    throw error;
  }
  const pinned = kept.pinned_state as unknown as ContractTypes["PinnedSessionState"];
  // Two branches of one session count their turns alike. The snapshot is the one of the branch that came first.
  if (pinned.active_contract !== undefined && pinned.active_contract.run_id !== run.run_id)
    return null;
  const refs = kept.messages_manifest as unknown as readonly { readonly position: number }[];
  return {
    tokens: kept.context_budget,
    branch: pinned.git_branch,
    commit: pinned.git_head_sha,
    changed_files: pinned.modified_files.length,
    // The first place is the prompt.
    messages: Math.max(0, new Set(refs.map(({ position }) => position)).size - 1),
    hooks: kept.hooks_executed,
    compaction: kept.compaction_diff,
  };
}
