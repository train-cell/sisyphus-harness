/** `inspect RUN` and `explain RUN`: what a run did turn by turn, and why it cost what it cost (plan H12). Both only read. */
import type { KernelClient, MethodResults } from "@harness/protocol";
import { madeFiles } from "@harness/tools";
import { numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { findRun, followerOf, NO_MODEL } from "../runs.ts";
import { checkOutputOf, checkOutputText } from "../show/check-output.ts";
import { contextText, storyText, thoughtText, turnText } from "../show/story.ts";
import { whyText } from "../show/why.ts";
import { storyOf } from "../work/story.ts";
import { thoughtOf } from "../work/thought.ts";
import { contextOf, type Told } from "../work/turns.ts";

export const inspect: Command = {
  name: "inspect",
  places: ["RUN"],
  options: { turn: { type: "string" }, check: { type: "string" } },
  summary: "what a run did, turn by turn",
  help: `RUN is an ID, the beginning of one, or "last".
  --turn N        one turn: its calls, what the model thought, and what it had before it
  --check NAME    everything that a check of the run has written, for example --check tests`,
  async run(invocation) {
    const { given, output, look } = invocation;
    const { told, system } = await read(invocation);
    const number = numberOf(given, "turn");
    const check = textOf(given, "check");
    if (check !== undefined) {
      if (number !== undefined) throw new UsageError("--turn and --check are two questions");
      const found = await checkOutputOf(system, told, check);
      output.result(found, () => checkOutputText(found, look));
      return EXIT.success;
    }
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
    const thought = await thoughtOf(system, told, number);
    output.result({ run_id: told.run.run_id, turn, thought, context }, () =>
      [
        turnText(turn, look),
        ...(thought === null ? [] : [thoughtText(thought, look)]),
        contextText(context, look),
      ].join("\n\n"),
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
  const listed = await inList(system, run);
  const came_from = { origin_id: listed?.origin_id ?? null, surface: session.surface };
  // In an account of the harness no program was ever at work, so none is gone.
  const is_lost = listed?.is_lost === true && session.model_profile !== NO_MODEL;
  const routes = items.toReversed();
  const { effects } = await system.call("run.review", { run_id });
  const made = await madeFiles(run.contract.project.root, effects);
  const about = { run, is_lost, story, routes, next_run_id, forked_from, came_from, made };
  return { told: about, system };
}

/** The record of a run does not carry who has asked for it and whether its program is gone, and the list does. */
async function inList(system: KernelClient, { run_id, session_id }: Told["run"]) {
  let cursor: string | null = null;
  do {
    const page: MethodResults["run.list"] = await system.call("run.list", {
      ...{ session_id, limit: 200 },
      ...(cursor === null ? {} : { cursor }),
    });
    const found = page.runs.find((one) => one.run_id === run_id);
    if (found !== undefined) return found;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return null;
}

const plain = ({ run, is_lost, made, ...told }: Told) => ({
  run_id: run.run_id,
  session_id: run.session_id,
  parent_run_id: run.parent_run_id ?? null,
  forked_from: told.forked_from,
  came_from: told.came_from ?? null,
  state: run.state,
  is_lost: is_lost === true,
  state_reason: run.state_reason ?? null,
  caps: run.contract.caps,
  usage: run.receipt?.usage ?? null,
  files: made?.files ?? [],
  more_files: made?.more ?? 0,
  routes: told.routes,
  next_run_id: told.next_run_id,
  ...told.story,
});
