/**
 * The conversations of an editor. A prompt is `run`, with the options that the person gave to this server: the same checks before it, the same
 * limits, hooks, memory and rules, and the same receipt. The conversation is one of the kernel, so the second prompt knows the first one, and
 * another server can show it again.
 */
import { randomUUID } from "node:crypto";
import { relative } from "node:path";
import { type AcpOptions, INVALID_PARAMS, NOT_FOUND, type Prompt } from "@harness/acp";
import { ACP_FLAG } from "@harness/acp/flag";
import { RequestError, type StopReason } from "@harness/acp/protocol";
import { BRAND, type KernelClient, type RunSummary } from "@harness/protocol";
import { readArguments } from "../arguments.ts";
import { codeOf } from "../cause.ts";
import type { Invocation } from "../command.ts";
import { run } from "../commands/run.ts";
import { NotAvailable } from "../errors.ts";
import { EXIT, type ExitCode, exitOfRun } from "../exit.ts";
import { eventsOf, hasEnded, isNoTask } from "../runs.ts";
import { receiptText } from "../show/receipt.ts";
import { outOfLists } from "../show/standing.ts";
import { Aftermath } from "../tui/aftermath.ts";
import { Paper } from "../tui/paper.ts";
import { whenGone } from "../work/again.ts";
import { EVERY_MODEL, isOn, storedFlags } from "../work/flags.ts";
import { listed } from "./listed.ts";
import { EditorStage, shower } from "./stage.ts";

/** The most that the kernel names at once. */
const MOST_RUNS = 500;

export interface ConversationsOptions {
  readonly on: Pick<Invocation, "io" | "output" | "kernel" | "look">;
  /** The project of the server. */
  readonly project: { readonly project_id: string; readonly root: string };
  /** Options of `run` that the person has chosen for every prompt, but for the mode. */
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
  async work(prompt: Prompt): Promise<StopReason> {
    const { sessionId, folder, text, brought, signal, editor } = prompt;
    const { io, output, kernel, look } = this.#options.on;
    const system = await kernel.system();
    // The person can have turned it off while the editor was open.
    await mustBeOn(system);
    // What they ask for goes before what the harness does of its own.
    this.#aftermath.stop();
    this.#working += 1;
    try {
      const { runs } = await runsOf(system, sessionId);
      await endLost(system, runs, signal);
      const paper = new Paper({
        ...{ form: "human", stop: signal, io, kernel, look, cwd: folder },
        onNote: (line) => {
          output.note(line);
          editor.note(line);
        },
      });
      const on = paper.invocation(await this.#given(prompt, runs.length > 0), text);
      const afterwards = (work: Parameters<Aftermath["add"]>[0]) => this.#aftermath.add(work);
      const stage = new EditorStage({ editor, brought, output: on.output, look, afterwards });
      const exit = await run.run({ ...on, stage } as Invocation);
      if (stage.runId !== null) this.#ends(editor, stage.runId, paper.text, exit);
      return reasonOf(exit);
    } finally {
      this.#working -= 1;
      if (this.#working === 0) this.#aftermath.begin();
    }
  }

  /** Shows a conversation of before, every word and call of it, and leaves it ready for the next prompt. */
  readonly load: AcpOptions["load"] = async ({ sessionId, editor, signal }) => {
    const { output, kernel, look } = this.#options.on;
    const system = await kernel.system();
    await mustBeOn(system);
    const session = await system
      .call("ledger.session_get", { session_id: sessionId })
      .catch((error: unknown) => {
        if (codeOf(error) !== "ERR_NOT_FOUND") throw error;
        throw new RequestError(NOT_FOUND, "the kernel has no such session");
      });
    if (session.surface !== "acp" || session.repo_root !== this.#options.project.root)
      throw new RequestError(
        INVALID_PARAMS,
        "that session was made in another folder or by another surface",
      );
    await endLost(system, (await runsOf(system, sessionId)).runs, null);
    const show = shower(editor, output, look);
    for (const { run_id, parent_run_id } of (await allRunsOf(system, sessionId)).toReversed()) {
      signal.throwIfAborted();
      const { contract, receipt } = await system.call("run.get", { run_id });
      // Whoever took a task over goes on with the same words of the person.
      if (parent_run_id === null) editor.person(contract.goal);
      for await (const event of eventsOf(system, run_id)) show(event);
      if (receipt === undefined) editor.closeCalls();
      else {
        const { terminal_state: state, state_reason } = receipt;
        this.#ends(editor, run_id, receiptText(receipt, look), exitOfRun({ state, state_reason }));
      }
      // A conversation of years is read as fast as the editor takes it, and never lies here whole.
      await editor.taken(signal);
    }
  };

  /** The conversations that an editor can open again. */
  readonly list: AcpOptions["list"] = async (wanted) => {
    const system = await this.#options.on.kernel.system();
    await mustBeOn(system);
    const out = await outOfLists(this.#options.on.kernel.appHome, async () => system);
    return listed(system, this.#options.project, wanted, out);
  };

  /** Nothing begins any more. The prompts have ended before. */
  close(): Promise<void> {
    return this.#aftermath.close();
  }

  #ends(editor: Prompt["editor"], id: string, text: string, exit: ExitCode): void {
    const { done, notDone } = this.#options.titles;
    const isGood = exit === EXIT.success;
    editor.result({ id, title: isGood ? done : notDone, text, isGood });
  }

  async #given({ sessionId, folder, mode }: Prompt, goesOn: boolean) {
    const { words, project } = this.#options;
    const place = relative(project.root, folder);
    // In the folder of the project itself a conversation of before keeps the places that it has, which are never more.
    const scope = place === "" || mode === "plan" ? [] : [`--scope=${place}`];
    // The project is named, so neither a word of a prompt nor a folder with a repository of its own leads to another one. So is the mode, or
    // the last run would say it.
    const all = [...words, `--mode=${mode}`, `--project=${project.root}`, ...scope];
    if (goesOn) return readArguments(run, [...all, `--session=${sessionId}`, "-"]);
    const given = readArguments(run, [...all, "-"]);
    // Nobody types this one: the editor knows the conversation by its ID before the first run is there.
    return { ...given, options: { ...given.options, conversation: sessionId } };
  }
}

interface RunsPage {
  readonly runs: readonly RunSummary[];
  readonly next: string | null;
}

/** The newest runs of a conversation, or the ones after `cursor`, the newest one first. A rewind is no task. */
async function runsOf(
  system: KernelClient,
  session_id: string,
  cursor: string | null = null,
): Promise<RunsPage> {
  const after = cursor === null ? {} : { cursor };
  const page = await system.call("run.list", { session_id, limit: MOST_RUNS, ...after });
  return { runs: page.runs.filter((one) => !isNoTask(one)), next: page.next_cursor };
}

async function allRunsOf(system: KernelClient, sessionId: string): Promise<RunSummary[]> {
  const all: RunSummary[] = [];
  let next: string | null = null;
  do {
    const page: RunsPage = await runsOf(system, sessionId, next);
    all.push(...page.runs);
    next = page.next;
  } while (next !== null);
  return all;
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
