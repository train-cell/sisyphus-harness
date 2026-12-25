/** One chat request as one run (plan H9, §6.2, D42): it begins, tells what it says, and ends with the caller. */
import { randomUUID } from "node:crypto";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { Trouble } from "../core/listen.ts";
import type { ChatWish } from "./chat.ts";
import { ApiError } from "./errors.ts";
import { type Run, tell } from "./follow.ts";
import type { ApiPorts } from "./ports.ts";
import { againWords, notAllowedWords, questionWords } from "./words.ts";

export interface Tokens {
  readonly prompt_tokens: number;
  readonly completion_tokens: number;
  readonly total_tokens: number;
  readonly prompt_tokens_details: { readonly cached_tokens: number };
  readonly completion_tokens_details?: { readonly reasoning_tokens: number };
}

export interface Ending {
  /** `length`: a limit of the run was reached before its end. */
  readonly reason: "stop" | "length";
  /** Null: nobody knows it, and then no number is made up. */
  readonly tokens: Tokens | null;
}

/** Whoever gets the answer: a stream of pieces, or one text at the end. */
export interface Listener {
  /** The run has begun. */
  begins(about: { readonly id: string; readonly model: string }): void;
  /** `isNew`: a new piece of text begins, and the ones before it stay. */
  text(words: string, isNew: boolean): Promise<void>;
  /** The piece that was being written does not count any more. `again` says so to whoever has read it already. */
  drop(again: string): Promise<void>;
}

export interface AnswerParts {
  readonly kernel: KernelClient;
  readonly ports: ApiPorts;
  readonly wish: ChatWish;
  readonly listener: Listener;
  /** Ends when the caller has gone, or the server stops. */
  readonly signal: AbortSignal;
  readonly note: (trouble: Trouble) => void;
  /** This run works for the request from now on, whatever becomes of the request. */
  readonly begun: (run_id: string) => void;
}

/** What a run says about a yes that nobody has given. */
const FOR_A_PERSON = new Set(["approval_required", "approval_expired", "approval_denied"]);
const OF_THE_MODEL = /^(?:provider|model|network|credential|connection)_/;

export async function answer(parts: AnswerParts): Promise<Ending> {
  const { kernel, ports, wish, signal } = parts;
  const { goal, model, tools } = wish;
  const begun = await ports.begin({ goal, model, tools }, signal);
  parts.begun(begun.run_id);
  let run_id = begun.run_id;
  let isLeftAlone = false;
  try {
    const { session_id } = begun;
    const { model_profile } = await kernel.call("ledger.session_get", { session_id });
    parts.listener.begins({ id: `chatcmpl-${run_id}`, model: model_profile });
    const receipts: ContractTypes["ResultReceipt"][] = [];
    for (;;) {
      const told = await listen(parts, run_id);
      if (told === "question") {
        // The person answers at their own screen, and the run goes on without this caller.
        isLeftAlone = true;
        return { reason: "stop", tokens: null };
      }
      if (told.receipt !== undefined) receipts.push(told.receipt);
      const next = await ports.next(told);
      if (next === null) {
        isLeftAlone = true;
        return { reason: reasonOf(told, ports), tokens: tokensOf(receipts) };
      }
      run_id = next;
      parts.begun(next);
    }
  } finally {
    if (!isLeftAlone) await stop(parts, run_id);
  }
}

/** Passes on what the run says. The end of the run is the answer, or that it waits for a person. */
async function listen(parts: AnswerParts, run_id: string): Promise<Run | "question"> {
  const { kernel, ports, wish, listener, signal } = parts;
  const about = { goal: wish.goal, command: ports.command };
  const summaries: string[] = [];
  for await (const told of tell(kernel, run_id, signal)) {
    if (told.kind === "text") await listener.text(told.text, told.isNew);
    else if (told.kind === "dropped") await listener.drop(againWords(wish.goal));
    else if (told.kind === "not_allowed") summaries.push(told.summary);
    else if (told.kind === "question") {
      await listener.text(questionWords(about, { ...told, run_id }), true);
      return "question";
    } else {
      if (summaries.length > 0)
        await listener.text(notAllowedWords(about, { run_id, summaries }), true);
      return told.run;
    }
  }
  throw new ApiError({ status: 499, code: "caller_gone", message: "nobody listens any more" });
}

function reasonOf(run: Run, { command }: ApiPorts): Ending["reason"] {
  const { run_id, state } = run;
  const reason = run.receipt?.state_reason ?? run.state_reason ?? "";
  if (state === "succeeded" || (state === "failed" && FOR_A_PERSON.has(reason))) return "stop";
  if (state === "budget_exhausted") return "length";
  const why = reason === "" ? "" : ` (${reason})`;
  const more = `See what it did: ${command} watch ${run_id}`;
  if (state === "cancelled")
    throw new ApiError({
      ...{ status: 500, code: "run_cancelled", hasBegun: true },
      message: `the run ${run_id} was stopped on this computer${why}. ${more}`,
    });
  const isOfModel = OF_THE_MODEL.test(reason);
  throw new ApiError({
    ...{ status: isOfModel ? 503 : 500, code: isOfModel ? "model_failed" : "run_failed" },
    hasBegun: true,
    message: `the run ${run_id} did not reach its goal${why}. ${more}`,
  });
}

function tokensOf(receipts: readonly ContractTypes["ResultReceipt"][]): Tokens | null {
  let [prompt, cached, written, thought] = [0, 0, 0, 0];
  if (receipts.length === 0) return null;
  for (const { usage } of receipts) {
    const { input_uncached_tokens, input_cached_tokens, output_tokens, reasoning_tokens } = usage;
    if (input_uncached_tokens === null || output_tokens === null) return null;
    cached += input_cached_tokens ?? 0;
    prompt += input_uncached_tokens + (input_cached_tokens ?? 0);
    written += output_tokens;
    thought += reasoning_tokens ?? 0;
  }
  return {
    prompt_tokens: prompt,
    completion_tokens: written,
    total_tokens: prompt + written,
    prompt_tokens_details: { cached_tokens: cached },
    ...(thought === 0 ? {} : { completion_tokens_details: { reasoning_tokens: thought } }),
  };
}

/** Nobody waits for the run any more. One that has just failed may have given its task to another one. */
async function stop({ kernel, ports, note }: AnswerParts, first: string): Promise<void> {
  try {
    for (let run_id: string | null = first; run_id !== null; ) {
      const { run } = await kernel.call("run.cancel", {
        command_id: randomUUID(),
        run_id,
        reason: "the program that asked for it has gone",
      });
      run_id = await ports.next(run);
    }
  } catch (error) {
    const code = error instanceof Error && "code" in error ? String(error.code) : "ERR_INTERNAL";
    note({ what: "run_failed", code, detail: `${first} could not be stopped: ${String(error)}` });
  }
}
