/**
 * Going on with a run that another worker left (plan H1). The record says what was sent, what was used and which calls have
 * a result. What it does not say is told to the model as it is: no call is run again to find out.
 */
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai";
import { RuntimeError } from "../errors.ts";
import type { JsonRecord, OpenedRun, RunEvent, RunStore } from "../kernel/run-store.ts";
import type { ModelInfo } from "../providers/types.ts";
import { estimateTokens } from "../providers/weight.ts";
import { ANSWER_FORM } from "./answer-form.ts";
import { ASIDE, ASIDE_ASKED } from "./aside.ts";
import { type Journal, STOPPED_BY_RULE, textOf } from "./journal.ts";
import { type NearLimit, nearOf } from "./near-limits.ts";
import type { TaskContract, ToolSpec } from "./ports.ts";
import type { CountedAnswer, RefusedAnswers, RefusedCalls } from "./refused.ts";
import type { Repeats } from "./repeats.ts";
import { type AttemptUse, bytesOf, Spend } from "./spend.ts";

export interface RecordedResult {
  readonly turn: number;
  readonly message: ToolResultMessage;
  readonly ok: boolean;
  /** Null when the call has worked. */
  readonly code: string | null;
  readonly callKey: string;
  readonly failureKey: string | null;
}

export interface UnansweredCall {
  readonly index: number;
  readonly id: string;
  readonly name: string;
  /** The record says that the call began. */
  readonly started: boolean;
}

/** The run as the workers before this one left it. */
export interface Recorded {
  readonly messages: readonly Message[];
  /** The first words of the user are there. In a run with a history others stand before them. */
  readonly hasGoal: boolean;
  /** Turns that were begun. */
  readonly turns: number;
  readonly uses: readonly AttemptUse[];
  /** A request was on its way when the worker stopped: nobody knows what it used. */
  readonly unfinishedRequest: boolean;
  /** Results in the order in which they were written, for the count of identical failures. */
  readonly results: readonly RecordedResult[];
  /** Calls of the last answer that have no result. */
  readonly unanswered: readonly UnansweredCall[];
  readonly lastRefused: boolean;
  /** Every whole answer, for the count of the refused ones. */
  readonly answers: readonly CountedAnswer[];
  /** Repeats of a request, which share one ceiling. */
  readonly retries: number;
  /** Answers that somebody who read along has ended. */
  readonly stops: number;
  /** Rounds in which a failed check was given back to the model. */
  readonly repairs: number;
  /** Times that an answer went back because of its form. */
  readonly formAsks: number;
  /** What the person has said while the run worked, oldest first. */
  readonly heard: readonly string[];
  /** What was said about limits that are near. */
  readonly nearLimits: readonly NearLimit[];
}

const callsIn = (answer: AssistantMessage) =>
  answer.content.filter((part) => part.type === "toolCall");

export async function readRecorded(
  opened: Pick<OpenedRun, "events">,
  store: Pick<RunStore, "read">,
): Promise<Recorded> {
  const messages: Message[] = [];
  const uses: AttemptUse[] = [];
  const results: RecordedResult[] = [];
  let turns = 0;
  let hasGoal = false;
  let unfinishedRequest = false;
  const answers: CountedAnswer[] = [];
  let retries = 0;
  let stops = 0;
  let repairs = 0;
  let formAsks = 0;
  const heard: string[] = [];
  const nearLimits: NearLimit[] = [];
  /** Questions beside the conversation that were on their way, by the number of their event. */
  const asides = new Map<number, AttemptUse>();
  let answer: AssistantMessage | null = null;
  let answered = new Map<number, ToolResultMessage>();
  let started = new Set<number>();
  const closeAnswer = () => {
    // Results were written as the calls ended. The conversation has them in the order of the calls.
    messages.push(...[...answered].sort(([a], [b]) => a - b).map(([, message]) => message));
    answered = new Map();
    started = new Set();
  };
  for (const event of opened.events) {
    const payload = event.payload as JsonRecord;
    if (event.event_type === "tool_start") {
      started.add(Number(payload.call));
    } else if (event.event_type === "tool_result") {
      const message = await kept<ToolResultMessage>(store, event);
      // A result counts only for the call at its place in the open answer, when it names that call and is the first one of it. Any other
      // one is a broken record, and a provider would refuse the request for it.
      const place = Number(payload.call);
      if (
        answer === null ||
        answered.has(place) ||
        callsIn(answer)[place]?.id !== message.toolCallId
      )
        continue;
      answered.set(place, message);
      results.push({
        turn: Number(payload.turn),
        message,
        ok: payload.ok === true,
        code: payload.ok === true ? null : String(payload.code),
        callKey: String(payload.call_key),
        failureKey: typeof payload.failure_key === "string" ? payload.failure_key : null,
      });
    } else if (payload.phase === "input") {
      closeAnswer();
      const message = await kept<Message>(store, event);
      messages.push(message);
      // A record of an earlier version has this role for words of the program too, and nobody had sent those.
      if (payload.role === "steer" && payload.delivers !== undefined) heard.push(textOf(message));
      hasGoal ||= payload.role === "user";
      answer = null;
    } else if (payload.phase === "context") {
      // From here on the conversation is this one.
      closeAnswer();
      messages.splice(0, messages.length, ...(await kept<Message[]>(store, event)));
      answer = null;
    } else if (payload.phase === "request") {
      turns = Math.max(turns, Number(payload.turn));
      unfinishedRequest = true;
    } else if (payload.phase === "retry") {
      uses.push(payload.use as AttemptUse);
      if (payload.reason === STOPPED_BY_RULE) {
        stops += 1;
        // The next request is another one, and it is written down before it begins.
        unfinishedRequest = false;
        // Another key that goes on at once is no repeat.
      } else if (payload.key === undefined || Number(payload.wait_ms) > 0) retries += 1;
      // The next attempt of this request may have been on its way.
    } else if (payload.phase === "answer") {
      closeAnswer();
      uses.push(payload.use as AttemptUse);
      unfinishedRequest = false;
      answers.push({
        turn: Number(payload.turn),
        refused: typeof payload.refused === "string" ? payload.refused : null,
        hasCalls: Number(payload.calls) > 0,
      });
      answer = await kept<AssistantMessage>(store, event);
      messages.push(answer);
    } else if (payload.phase === ASIDE_ASKED) {
      asides.set(event.run_seq, payload.most as AttemptUse);
    } else if (payload.phase === ASIDE) {
      asides.delete(Number(payload.of));
      uses.push(payload.use as AttemptUse);
    } else if (payload.phase === "repair") {
      repairs += 1;
    } else if (payload.phase === ANSWER_FORM) {
      formAsks += 1;
    } else {
      const near = nearOf(payload);
      if (near !== null) nearLimits.push(near);
    }
  }
  const unanswered = (answer === null ? [] : callsIn(answer))
    .map((call, index) => ({
      index,
      id: call.id,
      name: call.name,
      started: started.has(index),
    }))
    .filter(({ index }) => !answered.has(index));
  closeAnswer();
  // Nobody knows what became of them, and the budget holds them already.
  uses.push(...asides.values());
  const lastRefused = (answers.at(-1)?.refused ?? null) !== null;
  return {
    messages,
    hasGoal,
    turns,
    uses,
    unfinishedRequest,
    results,
    unanswered,
    lastRefused,
    answers,
    retries,
    stops,
    repairs,
    formAsks,
    heard,
    nearLimits,
  };
}

async function kept<T>(store: Pick<RunStore, "read">, event: RunEvent): Promise<T> {
  const handles = (event.payload as JsonRecord).message;
  if (!Array.isArray(handles)) {
    throw new RuntimeError("ERR_RECORD_GONE", `event ${event.run_seq} names no message`);
  }
  return JSON.parse(await store.read(handles as string[])) as T;
}

/** What the run has used so far, for its limits and its receipt. */
export function spentSoFar(
  contract: TaskContract,
  model: ModelInfo,
  local: boolean,
  recorded: Recorded,
  mostOutput: number,
): Spend {
  const spend = new Spend(contract.caps, model, local);
  for (let turn = 0; turn < recorded.turns; turn += 1) spend.beginTurn();
  for (const use of recorded.uses) spend.add(use);
  if (recorded.unfinishedRequest) {
    const bytes = recorded.messages.reduce((sum, message) => sum + bytesOf(message), 0);
    spend.add(spend.measure(null, true, estimateTokens(bytes), mostOutput));
  }
  return spend;
}

export function countAgain(
  recorded: Recorded,
  repeats: Repeats,
  refused: { readonly answers: RefusedAnswers; readonly calls: RefusedCalls },
): void {
  for (const answer of recorded.answers) refused.answers.count(answer);
  for (const result of recorded.results) {
    refused.calls.count(result.code, result.turn);
    if (result.failureKey === null) repeats.worked(result.callKey);
    else repeats.failed(result.callKey, result.failureKey, result.turn);
  }
}

/**
 * Results for the calls that the worker before this one left without one. None is run again, not even one that only reads:
 * the model hears what is known, and decides. `seen` says what the runtime saw of the open effects.
 */
export async function answerLeftCalls(
  recorded: Recorded,
  tools: readonly ToolSpec[],
  seen: string,
  journal: Journal,
  nowMs: number,
): Promise<ToolResultMessage[]> {
  const results: ToolResultMessage[] = [];
  for (const call of recorded.unanswered) {
    const changes = tools.find((tool) => tool.name === call.name)?.changes ?? true;
    const message: ToolResultMessage = {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text: whatIsKnown(call.started, changes, seen) }],
      isError: true,
      timestamp: nowMs,
    };
    await journal.result(message, {
      turn: recorded.turns,
      index: call.index,
      ok: false,
      code: "ERR_WORKER_LOST",
      callKey: "",
    });
    results.push(message);
  }
  return results;
}

function whatIsKnown(started: boolean, changes: boolean, seen: string): string {
  if (!started) return "The worker stopped before this call began. It was not run.";
  if (!changes)
    return "The worker stopped during this call, so its output is lost. It changed nothing.";
  const lead = "The worker stopped during this call. It was not run again.";
  // Its effects were settled, so it had ended, one way or the other. Only its output is missing.
  if (seen === "")
    return `${lead} It had ended, but its output is lost. Look before you repeat it.`;
  return `${lead} The runtime looked at what it changed:\n${seen}`;
}
