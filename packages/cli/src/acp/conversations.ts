/**
 * The conversations of an editor. A prompt is `run`, with the options that the person gave to this server: the same checks before it, the same
 * limits, hooks, memory and rules, and the same receipt. The conversation is one of the kernel, so the second prompt knows the first one, and
 * another server can show it again.
 */
import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import { INVALID_PARAMS, NOT_FOUND, type Prompt } from "@harness/acp";
import { ACP_FLAG } from "@harness/acp/flag";
import { RequestError, type StopReason } from "@harness/acp/protocol";
import { BRAND, type KernelClient, type RunSummary } from "@harness/protocol";
import { readArguments } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { run } from "../commands/run.ts";
import { NotAvailable } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { eventsOf, hasEnded, isRewind } from "../runs.ts";
import { receiptText } from "../show/receipt.ts";
import { Aftermath } from "../tui/aftermath.ts";
import { Paper } from "../tui/paper.ts";
import { whenGone } from "../work/again.ts";
import { EVERY_MODEL, isOn, storedFlags } from "../work/flags.ts";
import { projectAt } from "../work/project.ts";
import { EditorStage, shower } from "./stage.ts";

const MOST_RUNS = 500;

export interface ConversationsOptions {
  readonly on: Pick<Invocation, "io" | "output" | "kernel" | "look">;
  /** Options of `run` that the person has chosen for every prompt. */
  readonly words: readonly string[];
  /** The titles of a result, in the language of the person. */
  readonly titles: { readonly done: string; readonly notDone: string };
}

export async function mustBeOn(system: KernelClient): Promise<void> {
  if (isOn(ACP_FLAG.flag_id, EVERY_MODEL, await storedFlags(system))) return;
  throw new NotAvailable(
    `the server for editors is switched off. To switch it on: ${BRAND.command} flags set ${ACP_FLAG.flag_id} on`,
  );
}

export class Conversations {
  readonly #options: ConversationsOptions;
  readonly #aftermath: Aftermath;
  #working = 0;

  constructor(options: ConversationsOptions) {
    this.#options = options;
    this.#aftermath = new Aftermath((error) => options.on.output.note(`! ${codeOf(error)}`));
  }

  /** Works a prompt to its end. */
  async work({ sessionId, folder, text, signal, editor }: Prompt): Promise<StopReason> {
    const { io, output, kernel, look } = this.#options.on;
    const system = await kernel.system();
    // The person can have turned it off while the editor was open.
    await mustBeOn(system);
    // What they ask for goes before what the harness does of its own.
    this.#aftermath.stop();
    this.#working += 1;
    try {
      const runs = await runsOf(system, sessionId);
      await endLost(system, runs, signal);
      const paper = new Paper({
        ...{ form: "human", stop: signal, io, kernel, look, cwd: folder },
        onNote: (line) => {
          output.note(line);
          editor.note(line);
        },
      });
      const on = paper.invocation(await this.#given(sessionId, folder, runs), text);
      const afterwards = (work: Parameters<Aftermath["add"]>[0]) => this.#aftermath.add(work);
      const stage = new EditorStage({ editor, output: on.output, look, afterwards });
      const exit = await run.run({ ...on, stage } as Invocation);
      if (stage.runId !== null) this.#ends(editor, stage.runId, paper.text, exit);
      return reasonOf(exit);
    } finally {
      this.#working -= 1;
      if (this.#working === 0) this.#aftermath.begin();
    }
  }

  /** Shows a conversation of before, every word and call of it, and leaves it ready for the next prompt. */
  async load({ sessionId, folder, editor }: Omit<Prompt, "text" | "signal">): Promise<void> {
    const { io, output, kernel, look } = this.#options.on;
    const system = await kernel.system();
    await mustBeOn(system);
    const session = await system
      .call("ledger.session_get", { session_id: sessionId })
      .catch((error: unknown) => {
        if (codeOf(error) !== "ERR_NOT_FOUND") throw error;
        throw new RequestError(NOT_FOUND, "the kernel has no such session");
      });
    const { ref } = await projectAt(folder, io.env);
    if (session.surface !== "acp" || session.repo_root !== ref.root)
      throw new RequestError(
        INVALID_PARAMS,
        "that session was made in another folder or by another surface",
      );
    await endLost(system, await runsOf(system, sessionId), null);
    const show = shower(editor, output, look);
    for (const { run_id, parent_run_id } of (await runsOf(system, sessionId)).toReversed()) {
      const { contract, receipt } = await system.call("run.get", { run_id });
      // Whoever took a task over goes on with the same words of the person.
      if (parent_run_id === null) editor.person(contract.goal);
      for await (const event of eventsOf(system, run_id)) show(event);
      if (receipt === undefined) editor.closeCalls();
      else {
        const isGood = receipt.terminal_state === "succeeded";
        this.#ends(editor, run_id, receiptText(receipt, look), isGood ? 0 : 1);
      }
    }
  }

  /** Nothing begins any more. The prompts have ended before. */
  close(): Promise<void> {
    return this.#aftermath.close();
  }

  #ends(editor: Prompt["editor"], id: string, text: string, exit: ExitCode): void {
    const { done, notDone } = this.#options.titles;
    const isGood = exit === EXIT.success;
    editor.result({ id, title: isGood ? done : notDone, text, isGood });
  }

  async #given(sessionId: string, folder: string, runs: readonly RunSummary[]) {
    const { words, on } = this.#options;
    // The project is named, so no word of a prompt leads to another one.
    const all = [...words, `--project=${folder}`];
    if (runs.length > 0) return readArguments(run, [...all, `--session=${sessionId}`, "-"]);
    const { ref } = await projectAt(folder, on.io.env);
    const place = relative(ref.root, folder);
    const isPlan = words.includes("--mode=plan");
    const scope = place === "" || isPlan ? [] : [`--scope=${place}`];
    const given = readArguments(run, [...all, ...scope, "-"]);
    // Nobody types this one: the editor knows the conversation by its ID before the first run is there.
    return { ...given, options: { ...given.options, conversation: sessionId } };
  }
}

/** The runs of a conversation, the newest one first. A rewind is no task. */
async function runsOf(system: KernelClient, session_id: string): Promise<readonly RunSummary[]> {
  const { runs } = await system.call("run.list", { session_id, limit: MOST_RUNS });
  return runs.filter((one) => !isRewind(one));
}

/**
 * Closes a run whose server was killed, so that its conversation can go on. The kernel refuses that while somebody works on the run, and it
 * needs a few seconds until it knows. With a signal that time is waited for, and what is still open then is told by `run`.
 */
async function endLost(
  system: KernelClient,
  runs: readonly RunSummary[],
  signal: AbortSignal | null,
): Promise<void> {
  for (const { run_id } of runs.filter((one) => !hasEnded(one))) {
    const close = () => system.call("run.close", { run_id, command_id: randomUUID() });
    const closed = signal === null ? close() : whenGone("ERR_WORKER_ALIVE", close, signal);
    // intentionally ignored: somebody works on it, or it waits for a person, and `run` says so with the next step
    await closed.catch(() => signal?.throwIfAborted());
  }
}

/** `refusal` is not among them: with it an editor would take the prompt out of the conversation, and the kernel has it. */
function reasonOf(exit: ExitCode): StopReason {
  if (exit === EXIT.interrupted) return "cancelled";
  return exit === EXIT.budgetExhausted ? "max_turn_requests" : "end_turn";
}
