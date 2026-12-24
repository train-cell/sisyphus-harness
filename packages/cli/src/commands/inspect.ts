/** `inspect RUN` and `explain RUN`: what a run did turn by turn, and why it cost what it cost (plan H12). Both only read. */
import type { KernelClient } from "@harness/protocol";
import { numberOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { findRun, followerOf } from "../runs.ts";
import { contextText, storyText, turnText } from "../show/story.ts";
import { whyText } from "../show/why.ts";
import { storyOf } from "../work/story.ts";
import { contextOf, type Told } from "../work/turns.ts";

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
  const { items } = await system.call("route.list", { run_id });
  const next_run_id = await followerOf(system, run);
  const session = await system.call("ledger.session_get", { session_id: run.session_id });
  const { parent_session_id: parent, forked_from_turn: turn } = session;
  const forked_from = parent === null ? null : { session_id: parent, turn: turn ?? 0 };
  return { told: { run, story, routes: items.toReversed(), next_run_id, forked_from }, system };
}

const plain = ({ run, story, routes, next_run_id, forked_from }: Told) => ({
  run_id: run.run_id,
  session_id: run.session_id,
  parent_run_id: run.parent_run_id ?? null,
  forked_from,
  state: run.state,
  state_reason: run.state_reason ?? null,
  caps: run.contract.caps,
  usage: run.receipt?.usage ?? null,
  routes,
  next_run_id,
  ...story,
});
