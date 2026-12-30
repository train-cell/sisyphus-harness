/**
 * One run, from its contract to its receipt (plan 7.1, H4). The vendored loop drives the turns. This file decides what a
 * turn may cost, what is written down, when the run is over, and what the receipt says.
 */
import { isDeepStrictEqual } from "node:util";
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
  type AgentContext,
  type AgentEvent,
  type AgentLoopConfig,
  type AgentMessage,
  runAgentLoop,
} from "@harness/pi-agent";
import { canonicalJson, decode } from "@harness/protocol";
import { type CheckedAnswer, lineOf } from "../checks/answer.ts";
import type { ToolShape } from "../checks/arguments.ts";
import { type Clock, systemClock } from "../clock.ts";
import { codeOf, RuntimeError } from "../errors.ts";
import { FlagSet } from "../flags/registry.ts";
import { jobEventOf } from "../jobs/report.ts";
import type { AttemptEnd, Interruption, ResultReceipt, RunStore } from "../kernel/run-store.ts";
import type { Redact } from "../learning/guard.ts";
import type { Admitted, ModelInfo, ProviderAdapter } from "../providers/types.ts";
import { estimateTokens, leastAnswerOf, type Weight } from "../providers/weight.ts";
import { type AttemptFailure, mayHaveWorked, SharedRetries } from "../retry/policy.ts";
import { callAttributes, languageMix } from "../trace/attributes.ts";
import { type FrontWritten, frontHash, frontWritten } from "../trace/cache-miss.ts";
import type { EndSpan, RunTrace } from "../trace/trace.ts";
import { admit, isFolder, offeredTools } from "./admission.ts";
import {
  ANSWER_FORM,
  ANSWER_MISFIT,
  type AnswerForm,
  formAskText,
  MOST_FORM_ASKS,
} from "./answer-form.ts";
import { RunControl } from "./control.ts";
import { mustBeWhole, saidByProgram } from "./conversation.ts";
import { allKnown, fateLines, lookAtOpenEffects } from "./effects.ts";
import { Journal, type Observer, saidIn } from "./journal.ts";
import { answerWithoutKeys } from "./keyless.ts";
import { type Attempted, type LimitWait, streamAnswer } from "./model-call.ts";
import { NEAR_LIMIT, type NearLimit, NearLimits } from "./near-limits.ts";
import { type Fewer, fewerPictures, kept, sentOf, withPictures } from "./pictures.ts";
import type {
  Beside,
  CheckResult,
  CheckRunner,
  ContextDoor,
  History,
  Inbox,
  Steering,
  StreamWatch,
  TaskContract,
  Told,
  ToolGate,
  ToolHost,
  ToolSpec,
} from "./ports.ts";
import { receiptOf, type Undone } from "./receipt.ts";
import { RefusedAnswers, RefusedCalls } from "./refused.ts";
import { Repeats } from "./repeats.ts";
import { answerLeftCalls, countAgain, type Recorded, readRecorded, spentSoFar } from "./resume.ts";
import { DEFAULT_SETTINGS, type RunSettings } from "./settings.ts";
import { shortenResults } from "./shorter.ts";
import {
  type AttemptUse,
  endOfTime,
  NO_USE,
  Sizes,
  type Spend,
  timeForChecks,
  totalUse,
  type Usage,
} from "./spend.ts";
import { StoppedAnswers } from "./stopped.ts";
import { ToolRunner } from "./tools.ts";
import { repairText, runChecks, verdict } from "./verify.ts";

export interface RunDeps {
  readonly provider: ProviderAdapter;
  readonly modelId: string;
  readonly systemPrompt: string;
  readonly host: ToolHost;
  readonly gate: ToolGate;
  readonly store: RunStore;
  readonly checks?: CheckRunner;
  /** What the last answer has to look like. Without it every answer will do. */
  readonly answerForm?: AnswerForm;
  readonly steering?: Steering;
  /** What people and jobs have for this run while it works. */
  readonly inbox?: Inbox;
  /** The helpers that work beside this run. What they say comes through the inbox. */
  readonly beside?: Beside;
  /** The waiting message whose text is the goal: a run that began for it delivers it with its first words. */
  readonly goalMessage?: string;
  /** For a run below another one that works in the conversation of a person: what that person has asked for. The goal can begin with it. */
  readonly goalOfPerson?: string;
  /**
   * The conversation that this run goes on with. Give it again to a worker that takes the run over: until the run has written it
   * down, nobody else knows it.
   */
  readonly history?: History;
  /** The door for compaction. */
  readonly context?: ContextDoor;
  /** Where the requests of several runs wait for one model. Without it nobody waits. */
  readonly line?: Line;
  /** What runs below this one have used, for example a review. It is asked once, before the receipt, which counts it too. */
  readonly usageBelow?: () => Promise<readonly Usage[]>;
  readonly undone?: Undone;
  /** Reads along while the model answers. */
  readonly watch?: StreamWatch;
  /** Cancels the run. Abort it with `Cancelled` to say why. */
  readonly signal?: AbortSignal;
  /** Without it every flag is off. */
  readonly flags?: FlagSet;
  readonly settings?: Partial<RunSettings>;
  readonly observe?: Observer;
  /** The trace of the run (plan §15). Without it the run writes no spans and works as before. */
  readonly trace?: RunTrace;
  readonly clock?: Clock;
  readonly random?: () => number;
  /**
   * Asked when a provider takes nothing more until a time that it has named, and no repeat is left that a run makes by itself. True: the run
   * waits until then, with the same model and the same budget. Absent: it ends, as it does after a no.
   */
  readonly mayWait?: (wait: LimitWait, signal: AbortSignal) => Promise<boolean>;
  /** Takes the credentials out of the words of a provider, which can repeat them. The kernel knows only the ones that it stores. */
  readonly redact?: Redact;
  readonly projectExists?: (root: string) => Promise<boolean>;
}

/** Gives a place for one request, and gets it back when the attempt has ended. */
export interface Line {
  /** Waits. It rejects when the signal comes first, and then no place is taken. */
  enter(signal: AbortSignal): Promise<() => void>;
}

export interface RunResult {
  /** As the record has it. */
  readonly receipt: ResultReceipt;
  /** The last answer of the model, or an empty text. */
  readonly answer: string;
  /** How often each flag changed what the run did. */
  readonly flagsFired: Readonly<Record<string, number>>;
  /** Limits that came near while the run worked, each with the last that was said about it. */
  readonly nearLimits: readonly NearLimit[];
}

/**
 * Runs a task to its end, or goes on with one that another worker left. It throws only when there can be no receipt: the
 * contract is wrong, the record cannot be written, or another worker holds the run.
 */
export async function runTask(given: TaskContract, deps: RunDeps): Promise<RunResult> {
  const contract = decode("TaskContract", given);
  return new TaskRun(contract, deps).toEnd();
}

/** What the record of the budget hears about an attempt. What the provider has said is kept apart from what we estimate. */
function endOf({ attempt }: Attempted, use: AttemptUse, costUsd: number | null): AttemptEnd {
  if (!mayHaveWorked(attempt)) return { outcome: "not_made" };
  const { usage: counts, ended } = attempt.wire();
  const atMost = { tokens: use.tokens, costUsd: use.cost };
  if (counts === null) return { outcome: "unknown", atMost };
  const { inputTotal, output } = counts;
  const tokens = inputTotal === null || output === null ? null : inputTotal + output;
  return { outcome: "used", tokens, costUsd, atMost, inputTokens: ended ? inputTotal : null };
}

/** The budget of one attempt, and the numbers by which it was taken. */
interface Paid extends Admitted {
  readonly inputTokens: number;
}

/** Leaves the vendored loop from inside one of its hooks. The reason is in the control. */
class Left extends Error {}

class TaskRun {
  readonly #contract: TaskContract;
  readonly #deps: RunDeps;
  readonly #settings: RunSettings;
  readonly #clock: Clock;
  /** Ends the span of the turn that is running. Null between turns and without a trace. */
  #turnEnd: EndSpan | null = null;
  /** The shares of the letters of the goal. The goal does not change, so they are counted once for the run. */
  readonly #language: string | null;
  readonly #flags: FlagSet;
  readonly #control = new RunControl();
  readonly #repeats = new Repeats();
  readonly #refused: RefusedAnswers;
  readonly #refusedCalls: RefusedCalls;
  readonly #journal: Journal;
  /** The thinking that the provider has refused. The conversation goes on without it. */
  readonly #notTaken = new Set<string>();
  #shared: SharedRetries;
  readonly #sizes = new Sizes();
  /** Messages that are in the record already when the loop takes them. */
  readonly #recorded = new WeakSet<object>();
  /** Results as they were written down, by the message that the loop made of them. */
  readonly #written = new WeakMap<object, Message>();
  #tools: ToolRunner | null = null;
  readonly #offered: readonly ToolSpec[];
  readonly #shapes: ReadonlyMap<string, ToolShape>;
  readonly #hashes = new WeakMap<Message, string>();
  /** The messages of the last request that this worker has sent, as hashes. */
  #before: readonly string[] = [];
  #spend: Spend | null = null;
  #checked: CheckedAnswer | null = null;
  #use: AttemptUse = { usage: NO_USE, tokens: 0, cost: 0 };
  /** What the runtime itself has to say to the model before the next request. */
  readonly #corrections: string[] = [];
  /** What the person has said to this run while it worked, also to the workers before this one. */
  readonly #heard: string[] = [];
  #repairs = 0;
  #formAsks = 0;
  readonly #nearLimits = new NearLimits();
  /** From this moment on no request is sent any more, so that the checks still have time. */
  #checksFrom: ReturnType<typeof endOfTime> = null;
  readonly #stopped: StoppedAnswers;
  #results: CheckResult[] = [];
  /** Gives back the place in the line. */
  #leaveLine: () => void = () => undefined;
  /** Another run has asked for this one, so its goal is no word of a person, unless it has it from one (`goalOfPerson`). */
  #isBelow = false;
  #answer = "";
  #answerHandles: readonly string[] = [];

  constructor(contract: TaskContract, deps: RunDeps) {
    this.#contract = contract;
    this.#deps = deps;
    this.#settings = { ...DEFAULT_SETTINGS, ...deps.settings };
    this.#clock = deps.clock ?? systemClock;
    this.#language = languageMix(contract.goal);
    this.#flags = deps.flags ?? FlagSet.allOff();
    this.#journal = new Journal(deps.store, deps.observe);
    this.#shared = new SharedRetries(this.#settings.sharedRetries);
    this.#refused = new RefusedAnswers(this.#repeats, this.#settings.maxRefusedAnswers);
    this.#refusedCalls = new RefusedCalls(this.#settings.maxRefusedCalls);
    this.#stopped = new StoppedAnswers({
      watch: deps.watch,
      most: this.#settings.maxStoppedAnswers,
      journal: this.#journal,
      isChanging: () => this.#runner().isChanging,
    });
    this.#offered = offeredTools(contract, deps.host.tools);
    this.#shapes = new Map(this.#offered.map((tool) => [tool.name, tool]));
  }

  async toEnd(): Promise<RunResult> {
    const { store } = this.#deps;
    const opened = await store.open();
    if (canonicalJson(opened.run.contract) !== canonicalJson(this.#contract)) {
      throw new RuntimeError(
        "ERR_CONTRACT_CHANGED",
        "the record has another contract for this run",
      );
    }
    this.#isBelow = opened.run.parent_run_id !== undefined;
    this.#control.listenToStore(store.interrupted);
    this.#control.listenToCaller(this.#deps.signal);
    const stopTimer = this.#limitTime(opened.run.created_at);
    try {
      await this.#work(opened.run.state, await readRecorded(opened, store));
      return this.#resultOf(await this.#finish(opened.run.created_at));
    } catch (error) {
      // A worker that lost the run does not speak for it, also not when the next worker has ended it by now.
      const why = store.interrupted.reason as Interruption | undefined;
      if (why?.kind === "lost" || codeOf(error) === "ERR_STALE_LEASE") throw error;
      // Whoever ended the run from outside wrote a receipt, and then every write of this worker is refused.
      const stands = await store.receipt().catch(() => null); // intentionally ignored: the first error is thrown
      if (stands !== null) return this.#resultOf(stands);
      throw error;
    } finally {
      this.#endTurn();
      this.#leaveLine();
      stopTimer?.();
      this.#control.dispose();
    }
  }

  /** The span of one attempt that was really sent. An attempt that a rule refused was never a request. */
  #traceAttempt(turn: number, { attempt, timing }: Attempted, paid: Paid | null): void {
    const trace = this.#deps.trace;
    if (trace === undefined || !mayHaveWorked(attempt)) return;
    const wire = attempt.wire();
    const end: EndSpan = trace.call(turn, {}, timing?.startedMs);
    end(
      callAttributes({
        providerId: this.#deps.provider.id,
        modelId: this.#deps.modelId,
        timing,
        counts: wire.usage,
        finish: wire.finish,
        predictedInput: paid?.inputTokens ?? null,
      }),
      wire.ended ? "OK" : "ERROR",
    );
  }

  /** Ends the span of the turn that is running, if there is one. */
  #endTurn(): void {
    const end = this.#turnEnd;
    this.#turnEnd = null;
    end?.();
  }

  #resultOf(receipt: ResultReceipt): RunResult {
    const flagsFired = this.#flags.uses();
    return { receipt, answer: this.#answer, flagsFired, nearLimits: this.#nearLimits.said };
  }

  /** The time limit of the contract and its deadline, whichever comes first. */
  #limitTime(createdAt: string): (() => void) | null {
    const first = endOfTime(this.#contract, createdAt, this.#settings.graceMs);
    if (first === null) return null;
    const from = first.at - timeForChecks(first.at - Date.parse(createdAt));
    this.#checksFrom = { at: from, reason: first.reason };
    const over = () => this.#control.end("budget_exhausted", first.reason);
    const left = first.at - this.#clock.now();
    if (left <= 0) {
      over();
      return null;
    }
    return this.#clock.after(left, over);
  }

  async #work(state: string, recorded: Recorded): Promise<void> {
    const { provider, modelId, host } = this.#deps;
    this.#heard.push(...recorded.heard);
    if (state !== "reconciling") {
      const begun = recorded.turns > 0 || recorded.messages.length > 0;
      await this.#journal.event({
        type: "status",
        payload: begun ? { phase: "resumed", drop_text: true } : { phase: "started" },
        ...(state === "running" ? {} : { nextState: "running" }),
      });
    }
    const model = provider.model(modelId);
    if (model !== null)
      this.#spend = spentSoFar(this.#contract, model, provider.local, recorded, this.#most(model));
    const refusal = await admit(
      this.#contract,
      provider,
      model,
      this.#spend,
      this.#deps.projectExists ?? isFolder,
    );
    const looker = {
      host,
      store: this.#deps.store,
      journal: this.#journal,
      clock: this.#clock,
      graceMs: this.#settings.graceMs,
    };
    this.#tools = new ToolRunner({
      ...looker,
      contract: this.#contract,
      tools: this.#offered,
      gate: this.#deps.gate,
      control: this.#control,
      repeats: this.#repeats,
      counts: (code, turn) => {
        // The rules of the person are wrong, so the kernel judges nothing any more. No other call would be allowed either.
        if (code?.startsWith("ERR_RULES_")) this.#control.end("failed", "rules_invalid");
        if (this.#refusedCalls.count(code, turn)) this.#control.end("failed", "calls_refused");
      },
      maxOutputBytes: this.#settings.maxToolOutputBytes,
      width: this.#settings.parallelism,
      ...(this.#deps.inbox === undefined ? {} : { inbox: this.#deps.inbox }),
      ...(this.#deps.trace === undefined ? {} : { trace: this.#deps.trace }),
    });
    let seen = "";
    if (state === "reconciling") {
      const fates = await lookAtOpenEffects(looker);
      if (!allKnown(fates)) {
        this.#control.end("failed", "effect_unknown");
        return;
      }
      if (fates.length === 0) {
        await this.#journal.event({
          type: "status",
          payload: { phase: "resumed" },
          nextState: "running",
        });
      }
      seen = fateLines(fates);
    }
    countAgain(recorded, this.#repeats, { answers: this.#refused, calls: this.#refusedCalls });
    this.#repairs = recorded.repairs;
    this.#formAsks = recorded.formAsks;
    this.#nearLimits.sayAgain(recorded.nearLimits);
    this.#stopped.countAgain(recorded.stops);
    this.#shared = new SharedRetries(this.#settings.sharedRetries - recorded.retries);
    const left = await answerLeftCalls(
      recorded,
      host.tools,
      seen,
      this.#journal,
      this.#clock.now(),
    );
    const messages = [...recorded.messages, ...left];
    if (messages.length === 0) messages.push(...(await this.#goOnFromHistory()));
    if (refusal !== null) this.#control.end("failed", refusal);
    if (model === null || this.#control.stop !== null) return;
    if (!this.#whole(messages)) return;
    await this.#sayNearLimits(recorded.turns);
    await this.#loop(model, messages, recorded);
  }

  /** A conversation that a provider would refuse is not sent. The run ends as a broken context, before any request. */
  #whole(messages: readonly Message[]): boolean {
    try {
      mustBeWhole(messages);
      return true;
    } catch {
      this.#control.end("failed", "context_failed");
      return false;
    }
  }

  /** The system prompt is the one of this run, also when an earlier run of the session had another one. */
  async #goOnFromHistory(): Promise<Message[]> {
    const { history, systemPrompt } = this.#deps;
    if (history === undefined) return [];
    const { entry, turn } = history;
    const before = history.messages.filter(({ role }) => role !== "system");
    const timestamp = this.#clock.now();
    const messages: Message[] = [{ role: "system", content: systemPrompt, timestamp }, ...before];
    if (!this.#whole(messages)) return [];
    await this.#journal.context(messages, 0, { entry, turn });
    return messages;
  }

  async #loop(model: ModelInfo, messages: Message[], recorded: Recorded): Promise<void> {
    const prompts = this.#firstPrompts(messages, recorded.hasGoal);
    const last = messages.at(-1);
    if (prompts.length === 0 && last?.role === "assistant") {
      // The worker before this one had an answer and stopped before the checks, or before it said what was wrong.
      this.#answer = saidIn(last);
      if (recorded.lastRefused)
        this.#corrections.push("The last answer could not be used. Send it again.");
      else prompts.push(...(await this.#afterAnswer()));
      if (this.#control.stop !== null || (prompts.length === 0 && !recorded.lastRefused)) return;
    }
    const turns = (given: AgentMessage[], before: Message[]) =>
      runAgentLoop(
        given,
        { messages: before, tools: this.#tools?.forLoop() ?? [] },
        this.#config(model),
        (event) => this.#onEvent(event),
        this.#control.signal,
        (_model, context, options) =>
          streamAnswer(
            this.#callOf(model, context.messages),
            context,
            options?.signal ?? this.#control.signal,
          ),
      );
    try {
      await turns(prompts, messages);
      for (let next = this.#stopped.take(); next !== null; next = this.#stopped.take()) {
        if (this.#control.stop !== null) break;
        await turns([], [...next.before, await this.#say(next.text, "program")]);
      }
    } catch (error) {
      if (!(error instanceof Left)) this.#control.broken(error);
    }
  }

  /** The system prompt and the goal, as far as they are not in the conversation yet. */
  #firstPrompts(messages: readonly Message[], hasGoal: boolean): AgentMessage[] {
    const timestamp = this.#clock.now();
    const prompts: AgentMessage[] = [];
    if (!messages.some((message) => message.role === "system")) {
      prompts.push({ role: "system", content: this.#deps.systemPrompt, timestamp });
    }
    if (!hasGoal) {
      prompts.push({ role: "user", content: this.#contract.goal, timestamp });
    }
    return prompts;
  }

  #config(model: ModelInfo): AgentLoopConfig {
    const { provider } = this.#deps;
    return {
      // The vendored loop only passes this on. The adapter knows its model itself.
      model: {
        id: model.id,
        name: model.id,
        api: provider.dialects[0] ?? "openai-completions",
        provider: provider.id,
        baseUrl: "",
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        reasoning: false,
        contextWindow: model.contextWindow,
        maxTokens: model.maxOutputTokens,
      },
      convertToLlm: (all) => all as Message[],
      toolExecution: "parallel",
      prepareRequest: async ({ context }) => this.#beforeRequest(context, model),
      refuseToolCalls: () => {
        const refusal = this.#runner().refusal();
        return refusal === null ? undefined : (call) => refusal(call.id);
      },
      finishTurn: async () => (this.#control.stop === null ? undefined : { action: "end" }),
      getSteeringMessages: async () => this.#steer(),
      getFollowUpMessages: async () => this.#afterAnswer(),
    };
  }

  #runner(): ToolRunner {
    if (this.#tools === null) throw new TypeError("the tools are not ready");
    return this.#tools;
  }

  #spent(): Spend {
    if (this.#spend === null) throw new TypeError("no model was chosen");
    return this.#spend;
  }

  /** The last point before money and time are spent on a turn. */
  async #beforeRequest(
    context: AgentContext,
    model: ModelInfo,
  ): Promise<{ context: AgentContext } | undefined> {
    // The turn begins here, before its context is assembled, so that the spans of the context lie inside it.
    const startedMs = this.#clock.now();
    this.#leaveIfStopped();
    const spend = this.#spent();
    // The last part of the time belongs to the checks: they say where the work stands, and one more request would not.
    const hasWork = spend.turns > 0 && this.#canCheck();
    const late = this.#checksFrom !== null && this.#clock.now() >= this.#checksFrom.at;
    const limit = spend.reached() ?? (hasWork && late ? this.#checksFrom?.reason : null) ?? null;
    if (limit !== null) {
      if (hasWork) await this.#check();
      this.#control.end("budget_exhausted", limit);
    }
    this.#leaveIfStopped();
    const messages = await this.#replaced(context.messages as Message[], spend.turns + 1);
    this.#leaveIfStopped();
    this.#endTurn();
    spend.beginTurn();
    // What stands in front of this request is written down, so that a cache that reads less later can be explained (plan 7.3).
    const sent = this.#asWritten(messages ?? (context.messages as Message[]));
    await this.#journal.event({
      type: "status",
      payload: { phase: "request", turn: spend.turns, front: this.#frontOf(model, sent) },
    });
    this.#turnEnd =
      this.#deps.trace?.turn(spend.turns, { language_mix: this.#language }, startedMs) ?? null;
    this.#leaveIfStopped();
    this.#stopped.asks(messages ?? (context.messages as Message[]));
    return messages === null ? undefined : { context: { ...context, messages } };
  }

  /** The conversation that takes the place of this one, written down before anybody gets it. */
  async #replaced(given: readonly Message[], turn: number): Promise<Message[] | null> {
    const { signal } = this.#control;
    // Each message as the record has it. Whoever keeps the context then finds it there, and so does a worker that takes the run over.
    const messages = this.#asWritten(given);
    let next: readonly Message[] | null = null;
    try {
      next = (await this.#deps.context?.({ turn, messages, signal })) ?? null;
      if (next !== null) mustBeWhole(next);
    } catch {
      // The old conversation may be too long by now, so nobody goes on with it. A stop that came first keeps its own reason.
      this.#control.end("failed", "context_failed");
    }
    if (next === null || this.#control.stop !== null) return null;
    await this.#journal.context(next, turn);
    return [...next];
  }

  /** The loop makes messages of its own for results. Those of the record say more, for example which pictures belong to them. */
  #asWritten(given: readonly Message[]): Message[] {
    return given.map((message) => this.#written.get(message) ?? message);
  }

  #leaveIfStopped(): void {
    if (this.#control.stop !== null) throw new Left();
  }

  /** What stands in front of a request, as hashes: the same hash means the same bytes. A message is hashed once, as it never changes. */
  #frontOf(model: ModelInfo, messages: readonly Message[]): FrontWritten {
    const before = this.#before;
    this.#before = messages.map((message) => this.#hashOf(message));
    const front = {
      model: model.id,
      effort: this.#settings.effort ?? null,
      rules: frontHash(this.#deps.systemPrompt),
      tools: frontHash([...this.#shapes.values()]),
      earlier: this.#before,
    };
    return frontWritten(front, before);
  }

  #hashOf(message: Message): string {
    let hash = this.#hashes.get(message);
    if (hash === undefined) {
      hash = frontHash(message);
      this.#hashes.set(message, hash);
    }
    return hash;
  }

  #callOf(model: ModelInfo, given: readonly Message[]): Parameters<typeof streamAnswer>[0] {
    const messages = this.#asWritten(given);
    const { provider } = this.#deps;
    const spend = this.#spent();
    const turn = spend.turns;
    // The request is longer than its messages, so what does not fit now fits even less when it is written.
    const { mostTokensPerPicture: forPicture = null } = model;
    const pictures = forPicture === null ? 0 : sentOf(messages).size * forPicture;
    const least = estimateTokens(this.#sizes.of(messages)) + pictures;
    const wanted = spend.room(
      { tokens: least, mostInputTokens: least },
      this.#most(model),
      leastAnswerOf(this.#deps.provider.dialects),
    );
    if (typeof wanted !== "number") {
      this.#control.end("budget_exhausted", wanted);
      throw new Left();
    }
    const cache = this.#flags.isOn("prompt_cache");
    if (cache) this.#flags.fired("prompt_cache");
    let paid: Paid | null = null;
    return {
      adapter: provider,
      request: {
        model,
        maxOutputTokens: wanted,
        ...(this.#settings.effort === undefined ? {} : { effort: this.#settings.effort }),
        cache,
        ...(cache ? { sessionId: this.#contract.session_id } : {}),
      },
      tools: this.#shapes,
      turn,
      rule: this.#settings.retry,
      fewerPictures: (all) => (forPicture === null ? null : fewerPictures(this.#asWritten(all))),
      shorter: shortenResults,
      shared: this.#shared,
      patience: this.#settings.patience,
      clock: this.#clock,
      random: this.#deps.random ?? Math.random,
      mayBegin: () => this.#hasPlace(),
      filled: (all) =>
        withPictures(this.#asWritten(all), forPicture !== null, (handles) =>
          this.#deps.store.bytes(handles),
        ),
      notTaken: this.#notTaken,
      reader: () => this.#stopped.reader(turn),
      onStopped: () => this.#stopped.stopped(turn, this.#use),
      admit: async (weight) => {
        paid = await this.#reserve(turn, model, weight, wanted);
        // The run is over, and its checks can take long.
        if (paid === null) this.#leaveLine();
        return paid;
      },
      onAttempt: async (done) => {
        this.#leaveLine();
        const before = paid;
        paid = null;
        this.#traceAttempt(turn, done, before);
        this.#use = this.#measured(done, before);
        spend.add(this.#use);
        const end = endOf(done, this.#use, spend.costOf(this.#use));
        if (before !== null) await this.#deps.store.settleCharge(before.chargeId, end);
      },
      onRetry: async (failure, _made, waitMs, untilMs, fewer, takeover) => {
        const about = { untilMs, picturesLeft: fewer?.left, takeover };
        await this.#journal.retry(turn, failure, waitMs, this.#use, about);
        if (fewer !== undefined) await this.#goesOnWith(fewer, given, turn);
      },
      mayWait: (failure, untilMs) => this.#mayWait(failure, untilMs),
      withoutKeys: (message) => answerWithoutKeys(this.#deps.store, message),
      onAnswer: (message, checked) => {
        this.#checked = checked;
        this.#runner().begin(turn, message, checked);
      },
      onFailure: async (failure, key) => {
        await this.#journal.refused(turn, failure, this.#wordsOf(failure), key);
        this.#control.end("failed", failure.reason);
      },
      onBroken: (error) => this.#control.broken(error),
    };
  }

  /** From here on the conversation is without these pictures, for this worker and for whoever reads the record. */
  async #goesOnWith({ messages }: Fewer, given: readonly Message[], turn: number): Promise<void> {
    await this.#journal.context(messages, turn);
    for (const [nth, message] of given.entries()) {
      const next = messages[nth];
      if (next !== undefined && next !== message) this.#written.set(message, next);
    }
  }

  #wordsOf({ said }: AttemptFailure): string | null {
    return said === null ? null : (this.#deps.redact?.(said) ?? said);
  }

  /** Whether somebody lets the run wait for the end of a limit. Its checks need their time after it. */
  async #mayWait(failure: AttemptFailure, untilMs: number): Promise<boolean> {
    const { mayWait } = this.#deps;
    if (mayWait === undefined) return false;
    const fits = untilMs < (this.#checksFrom?.at ?? Number.POSITIVE_INFINITY);
    const waitMs = untilMs - this.#clock.now();
    const wait = { reason: failure.reason, said: this.#wordsOf(failure), untilMs, waitMs, fits };
    return (await mayWait(wait, this.#control.signal)) && fits;
  }

  /** False when the run ended while it waited. */
  async #hasPlace(): Promise<boolean> {
    const { line } = this.#deps;
    if (line === undefined) return true;
    const { signal } = this.#control;
    try {
      this.#leaveLine = await line.enter(signal);
      return true;
    } catch (error) {
      if (signal.aborted) return false;
      throw error;
    }
  }

  /**
   * Takes budget for one attempt. Null when a limit is in the way that this run cannot see from its contract alone: of a run above it,
   * or of the owner for a turn, a day, a month or a provider. The record says which one, and the run is over.
   */
  async #reserve(
    turn: number,
    model: ModelInfo,
    weight: Weight,
    wanted: number,
  ): Promise<Paid | null> {
    const spend = this.#spent();
    const room = spend.room(weight, wanted, leastAnswerOf(this.#deps.provider.dialects));
    if (typeof room !== "number") {
      this.#control.end("budget_exhausted", room);
      return null;
    }
    try {
      const chargeId = await this.#deps.store.reserve({
        attempt: spend.attempts + 1,
        turn,
        providerId: this.#deps.provider.id,
        modelId: model.id,
        tokensHigh: weight.tokens + room,
        costUsdHigh: spend.highestCost(weight, room),
      });
      return { chargeId, maxOutputTokens: room, inputTokens: weight.tokens };
    } catch (error) {
      const code = codeOf(error);
      if (code !== "ERR_BUDGET_EXHAUSTED" && code !== "ERR_PRICE_UNKNOWN") throw error;
      const limit = error instanceof Error ? error.message : code;
      await this.#journal.event({
        type: "status",
        payload: { phase: "no_budget", turn, code, limit },
      });
      if (code === "ERR_PRICE_UNKNOWN") this.#control.end("failed", "cost_unknown");
      else this.#control.end("budget_exhausted", "budget_limit");
      return null;
    }
  }

  /** The most tokens that this run asks for in one answer. */
  #most(model: ModelInfo): number {
    return Math.min(this.#settings.maxOutputTokens, model.maxOutputTokens);
  }

  /** Of an answer that broke off nobody knows how much of it was made. It may have been all that was asked for. */
  #measured({ attempt, outputBytes }: Attempted, paid: Paid | null): AttemptUse {
    // It was stopped before its body was written.
    if (paid === null) return this.#spent().measure(null, false, 0, 0);
    const { usage, ended } = attempt.wire();
    const { inputTokens, maxOutputTokens: room } = paid;
    const output = ended ? Math.min(room, estimateTokens(outputBytes)) : room;
    return this.#spent().measure(usage, mayHaveWorked(attempt), inputTokens, output);
  }

  async #onEvent(event: AgentEvent): Promise<void> {
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (update.type === "text_delta") this.#journal.text(update.delta);
      return;
    }
    if (event.type !== "message_end") return;
    if (this.#control.stop !== null && this.#control.stop.kind !== "end") throw new Left();
    const message = event.message;
    const turn = this.#spent().turns;
    if (message.role === "toolResult") {
      const written = await this.#runner().recordUnrun(message);
      if (isDeepStrictEqual(written.content, message.content)) this.#written.set(message, written);
    } else if (message.role === "assistant") await this.#onAnswer(message, turn);
    else if (!this.#recorded.has(message)) await this.#onPrompt(message, turn);
  }

  async #onPrompt(message: Message, turn: number): Promise<void> {
    const asked = message.role === "user" ? this.#deps.goalMessage : undefined;
    try {
      await this.#journal.input(message, turn, message.role === "system" ? "system" : "user", {
        delivers: asked,
        below: this.#isBelow,
        person: this.#deps.goalOfPerson,
      });
    } catch (error) {
      if (asked === undefined || codeOf(error) !== "ERR_NOT_FOUND") throw error;
      // Whoever wrote it took it back before the work began.
      this.#control.end("cancelled", "message_withdrawn");
      throw new Left();
    }
  }

  async #onAnswer(message: AssistantMessage, turn: number): Promise<void> {
    // An answer that failed or was cancelled is not part of the conversation, and no provider gets it back.
    if (message.stopReason === "error" || message.stopReason === "aborted") return;
    const defect = this.#checked?.defect ?? null;
    this.#answer = saidIn(message);
    this.#answerHandles = await this.#journal.answer(message, turn, this.#use, defect);
    await this.#sayNearLimits(turn);
    const hasCalls = message.content.some((part) => part.type === "toolCall");
    const refused = defect?.code ?? null;
    const { ends, advice } = this.#refused.count({ turn, refused, hasCalls });
    if (ends !== null) this.#control.end("failed", ends);
    // Without a call there is no result that could say it, so the model hears it as a message.
    if (defect !== null && !hasCalls) this.#corrections.push(`${lineOf(defect)}${advice}`);
  }

  /** A person hears of a limit before it ends the work. The model hears nothing of it. */
  async #sayNearLimits(turn: number): Promise<void> {
    const { store, provider } = this.#deps;
    const { costsMoney, own } = this.#spent();
    const now = this.#clock.now();
    if (!this.#nearLimits.isDue(now, own)) return;
    const used = await store.limitsUsed(provider.id);
    const mine = used.filter(({ what }) => what === "tokens" || costsMoney);
    for (const near of this.#nearLimits.of(mine, now, own))
      await this.#journal.event({
        type: "status",
        payload: { phase: NEAR_LIMIT, turn, ...near },
      });
  }

  /** New words for the model: first what the runtime has to say, then what came for it meanwhile. */
  async #steer(): Promise<AgentMessage[]> {
    if (this.#control.stop !== null) return [];
    const notes = (await this.#deps.steering?.()) ?? [];
    const said: AgentMessage[] = [];
    for (const text of [...this.#corrections.splice(0), ...notes]) {
      said.push(await this.#say(text, "program"));
    }
    return [...said, ...(await this.#take())];
  }

  /** Delivers what waits in the record for this run. */
  async #take(): Promise<AgentMessage[]> {
    const { inbox } = this.#deps;
    if (inbox === undefined || this.#control.stop !== null) return [];
    // At its limit the run asks no more, so nobody would read them. They go on waiting, and begin the next task.
    if (this.#spent().reached() !== null) return [];
    const said: AgentMessage[] = [];
    for (const { id, text, holds, job } of await inbox()) {
      try {
        said.push(await this.#say(text, holds ? "steer" : "program", id));
        if (holds) this.#heard.push(text);
      } catch (error) {
        // Somebody took it back, or another run of the session has it. When it still waits, the refusal had another reason.
        if (codeOf(error) !== "ERR_NOT_FOUND") throw error;
        if ((await inbox()).some((other) => other.id === id)) throw error;
        continue;
      }
      // The end of a job is written in the record too, when its report goes into the conversation: a person sees it on the terminal.
      if (job !== undefined)
        await this.#journal.event({ type: "status", payload: jobEventOf(job) });
    }
    return said;
  }

  /** Writes the message down before the loop takes it, so the record has all of them in the order in which the model reads them. */
  async #say(told: Told, role: "steer" | "program", delivers?: string): Promise<Message> {
    const { text: content, pictures } = typeof told === "string" ? { text: told } : told;
    const words: Message = {
      ...{ role: "user", content, timestamp: this.#clock.now() },
      ...(await kept(pictures, (bytes) => this.#deps.store.keep(bytes))),
    };
    const message = role === "program" ? saidByProgram(words) : words;
    await this.#journal.input(message, this.#spent().turns, role, { delivers });
    this.#recorded.add(message);
    return message;
  }

  /**
   * The model has nothing more to do, but a helper that it has asked still works. The answer belongs to this run, so the model hears it before
   * the checks decide. At a limit nobody could read it any more, and nobody waits.
   */
  async #afterHelpers(): Promise<AgentMessage[]> {
    const { beside } = this.#deps;
    if (beside === undefined) return [];
    for (let isTold = false; ; ) {
      if (this.#control.stop !== null || this.#spent().reached() !== null) return [];
      if (!isTold && beside.atWork() > 0) {
        await this.#journal.event({
          type: "status",
          payload: { phase: "waits_for_helpers", count: beside.atWork() },
        });
        isTold = true;
      }
      const isOver = beside.atWork() === 0;
      if (!isOver) await beside.moment(this.#control.signal);
      const said = await this.#take();
      if (said.length > 0 || isOver) return said;
    }
  }

  /** The model has nothing more to do, so the checks decide. The answer is a message when the work goes on. */
  async #afterAnswer(): Promise<AgentMessage[]> {
    const heard = await this.#afterHelpers();
    if (heard.length > 0) return heard;
    if (this.#control.stop !== null) return [];
    const misfit = this.#deps.answerForm?.problemIn(this.#answer) ?? null;
    if (misfit !== null && this.#formAsks < MOST_FORM_ASKS) return this.#askForForm(misfit);
    const checks = this.#contract.acceptance_checks;
    await this.#check();
    if (this.#control.stop !== null) return [];
    const problem = verdict(checks, this.#results);
    if (problem !== "check_failed" || this.#repairs >= this.#flags.number("check_repair")) {
      const said = await this.#afterChecks();
      // What failed of the work itself is the first thing to say.
      if (misfit !== null && problem === null && said.length === 0)
        this.#control.end("failed", ANSWER_MISFIT);
      return said;
    }
    this.#repairs += 1;
    this.#flags.fired("check_repair");
    await this.#journal.event({
      type: "status",
      payload: { phase: "repair", round: this.#repairs },
      nextState: "running",
    });
    const failed = repairText(checks, this.#results);
    return [await this.#say(failed, "program"), ...(await this.#take())];
  }

  async #askForForm(problem: string): Promise<AgentMessage[]> {
    this.#formAsks += 1;
    await this.#journal.event({
      type: "status",
      payload: {
        phase: ANSWER_FORM,
        round: this.#formAsks,
        most: MOST_FORM_ASKS,
        problem: problem.split("\n", 1)[0] ?? "",
      },
    });
    return [await this.#say(formAskText(problem), "program"), ...(await this.#take())];
  }

  /** False when only a person could decide, or when nothing has to pass. */
  #canCheck(): boolean {
    return this.#contract.acceptance_checks.some(
      ({ kind, required }) => required && kind !== "person",
    );
  }

  async #check(): Promise<void> {
    await this.#journal.event({
      type: "status",
      payload: { phase: "verifying" },
      nextState: "verifying",
    });
    this.#results = await runChecks(
      this.#contract.acceptance_checks,
      this.#deps.checks,
      this.#journal,
      this.#control.signal,
      { clock: this.#clock, graceMs: this.#settings.graceMs },
    );
  }

  /** The last look before the receipt: what somebody wrote during the checks still belongs to this task. */
  async #afterChecks(): Promise<AgentMessage[]> {
    const said = await this.#take();
    if (said.length === 0) return said;
    const payload = { phase: "steered" };
    await this.#journal.event({ type: "status", payload, nextState: "running" });
    return said;
  }

  async #finish(startedUtc: string): Promise<ResultReceipt> {
    const { store } = this.#deps;
    const stop = this.#control.stop;
    if (stop?.kind === "broken") throw stop.error;
    if (stop?.kind === "ended") {
      const stands = await store.receipt();
      if (stands === null)
        throw new RuntimeError("ERR_RECORD_GONE", "the run ended without a receipt");
      return stands;
    }
    await this.#journal.flush();
    const { openEffects, approvals } = await store.account();
    const own = this.#spend?.usage ?? NO_USE;
    const below = (await this.#deps.usageBelow?.()) ?? [];
    return store.finish(
      receiptOf(this.#contract, {
        stop,
        results: this.#results,
        answer: this.#answerHandles,
        openEffects,
        approvals,
        usage: below.length === 0 ? own : totalUse([own, ...below]),
        heard: this.#heard,
        canRewind: await store.canRewind(),
        undone: stop === null ? ((await this.#deps.undone?.(this.#results)) ?? null) : null,
        startedUtc,
        nowMs: this.#clock.now(),
      }),
    );
  }
}
