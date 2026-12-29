/** The agents that a run asks a question while it works. Each one is a run below it that reads and changes nothing. */
import { adviceStep, helperStep, Room, type Step } from "@harness/orchestrator";
import { type Beside, type Effort, type RunGrant, SessionMessages } from "@harness/runtime";
import {
  type AdviceDesk,
  type AdviceWanted,
  HELPER_MS,
  type Helped,
  type HelperDesk,
  helpedText,
  MOST_ADVICE,
  type NamedHelper,
  ToolError,
} from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { messageOf } from "../cause.ts";
import { eventsOf } from "../runs.ts";
import { newRunId } from "../work/begin.ts";
import type { Caps } from "../work/budget.ts";
import { lastWords } from "../work/last-words.ts";
import { type Described, helperMayAsk } from "./described.ts";
import { type GuardOptions, HelperGuard } from "./guard.ts";
import type { HandsOptions } from "./hands.ts";
import { endOf, oneLook } from "./one-look.ts";

const MOST_AT_ONCE = 2;
/** So many may work beside the run or wait for their turn. Whoever asks for more has not thought about what it needs. */
const MOST_BESIDE = 4;
/** So much of what is left one helper may use at most. */
const SHARE = 4;
/** Advice is one answer, and one more try when that is cut off. */
const ADVICE_TURNS = 2;
/** A helper that may not even read something and then answer is of no use. */
const FEWEST_TURNS = 3;
/** So long nobody looks whether the person has said something, while the run waits for a helper. */
const MOMENT_MS = 500;
const MOST_QUESTION = 200;
/** So much of what a described helper is for goes into the definition of the tool. */
const MOST_LINE = 160;
/** In the record of the run that asks: which helpers work beside it, and which have said their word. */
export const HELPER_PHASE = "helper";
/** In the same record: a stronger model is asked now. It is counted there, so that whoever goes on with the run does not begin at zero. */
export const ADVICE_PHASE = "advice";

/** What the run that asks has open already. */
export interface HelpersRun extends Pick<HandsOptions, "system" | "tell"> {
  readonly grant: RunGrant;
  readonly guard: GuardOptions;
  readonly providerId: string;
  /** Stops the run, and its helpers with it. */
  readonly signal: AbortSignal;
  /** What a helper has said may have a secret in it that only the tools know by its look. */
  readonly redact: (text: string) => string;
}

type At = Pick<HandsOptions, "around" | "env" | "worker"> & {
  /** Those that somebody has described in a file. Only the ones that may work, and whose model this run may ask, can be chosen. */
  readonly described?: readonly Described[];
  /** `provider/model` that gives advice, when the person has named one. */
  readonly advisor?: string | undefined;
};

/** With what somebody below the run works. */
interface Looking extends Pick<HandsOptions, "planner" | "kinds" | "seesOnlyItsGoal"> {
  readonly effort?: Effort;
  readonly most?: Partial<Caps>;
}

export class Helpers implements HelperDesk, Beside {
  readonly named: readonly NamedHelper[];
  readonly #run: HelpersRun;
  readonly #at: At;
  readonly #described: readonly Described[];
  readonly #room = new Room(MOST_AT_ONCE);
  readonly #messages: SessionMessages;
  /** Those that work beside the run, each until its answer is written down. */
  readonly #beside = new Map<string, Promise<void>>();
  readonly #stop = new AbortController();
  /** Answers that were written down here. One that the run did not read before its end is of no use to anybody. */
  readonly #sent: string[] = [];
  readonly advice: AdviceDesk | null;
  #advised: Promise<number> | null = null;
  #opening: Promise<HelperGuard> | null = null;
  #guard: HelperGuard | null = null;

  constructor(run: HelpersRun, at: At) {
    this.#run = run;
    this.#at = at;
    this.#described = (at.described ?? []).filter(
      (one) =>
        one.state === "ready" && helperMayAsk(one, at.worker, run.grant.run.contract.privacy),
    );
    this.named = this.#described.map(({ name, description }) => ({
      name,
      line: oneLine(description, MOST_LINE),
    }));
    this.#messages = new SessionMessages(run.system, run.grant.run.session_id, run.redact);
    const { advisor } = at;
    this.advice =
      advisor === undefined
        ? null
        : { model: advisor, advise: (wanted, signal) => this.#advise(advisor, wanted, signal) };
  }

  ask(question: string, signal: AbortSignal, name?: string): Promise<Helped> {
    return this.#answer(question, newRunId(), signal, name);
  }

  async begin(question: string, name?: string): Promise<string> {
    if (this.#beside.size >= MOST_BESIDE)
      throw new ToolError(
        "ERR_TOO_MANY_HELPERS",
        `helper: ${MOST_BESIDE} helpers work beside you already. Wait for one of them, or read it yourself`,
        "none",
      );
    const { tell, signal } = this.#run;
    const run_id = newRunId();
    // Before it begins, so that whoever goes on after a crash knows of it.
    const known = tell({
      type: "status",
      payload: {
        ...{ phase: HELPER_PHASE, change: "begins", below: run_id },
        question: oneLine(question, MOST_QUESTION),
      },
    });
    const stop = AbortSignal.any([signal, this.#stop.signal]);
    const works = async () => {
      const helped = await this.#answer(question, run_id, stop, name).catch(
        (error: unknown): Helped => ({ run_id: null, answer: "", why: messageOf(error) }),
      );
      // Nobody is there any more who could read it.
      if (!stop.aborted) await this.#says(run_id, helped);
    };
    const work = known
      .then(works)
      .catch((error: unknown) =>
        this.#at.around.note(`the answer of a helper is lost: ${messageOf(error)}`),
      )
      .finally(() => this.#beside.delete(run_id));
    // Nothing is waited for before it has its place: the calls of one answer come at the same time.
    this.#beside.set(run_id, work);
    await known;
    return run_id;
  }

  async #advise(
    advisor: string,
    wanted: AdviceWanted,
    signal: AbortSignal,
  ): Promise<Helped | null> {
    const { tell, grant } = this.#run;
    const { run_id, contract } = grant.run;
    // Two calls of one answer come at the same time, so the place is taken before anything is waited for.
    const taken = (this.#advised ?? this.#timesAdvised()).then((times) => times + 1);
    this.#advised = taken;
    const times = await taken;
    if (times > MOST_ADVICE) return null;
    const below = newRunId();
    await tell({ type: "status", payload: { phase: ADVICE_PHASE, below, model: advisor } });
    this.#at.around.note(`asks ${advisor} for advice (${times} of at most ${MOST_ADVICE})`);
    const { system } = this.#run;
    const { effects } = await system.call("run.review", { run_id });
    const changed = effects.flatMap(({ kind, state, target }) =>
      kind === "file_write" && state !== "prepared" ? [target] : [],
    );
    const step = adviceStep(contract, { ...wanted, changed: [...new Set(changed)] });
    return this.#look(step, below, signal, {
      ...{ planner: advisor, kinds: [], most: { max_turns: ADVICE_TURNS } },
      // It can work on another computer, and the person has been told what it gets.
      seesOnlyItsGoal: true,
    });
  }

  async #timesAdvised(): Promise<number> {
    let times = 0;
    const { system, grant } = this.#run;
    for await (const { payload } of eventsOf(system, grant.run.run_id))
      if ((payload as { phase?: unknown }).phase === ADVICE_PHASE) times += 1;
    return times;
  }

  atWork(): number {
    return this.#beside.size;
  }

  async moment(signal: AbortSignal): Promise<void> {
    const over = new AbortController();
    const until = AbortSignal.any([signal, over.signal]);
    await Promise.race([...this.#beside.values(), rest(MOMENT_MS, until)]);
    over.abort();
  }

  /** For whoever goes on with a run whose program is gone: its helpers have gone with it, and the model waits for them. */
  async takeUp(): Promise<void> {
    const { system, grant } = this.#run;
    const { run_id } = grant.run;
    const open = new Set<string>();
    for await (const { payload } of eventsOf(system, run_id)) {
      const { phase, change, below } = payload as Readonly<Record<string, unknown>>;
      if (phase !== HELPER_PHASE || typeof below !== "string") continue;
      if (change === "begins") open.add(below);
      else open.delete(below);
    }
    for (const helper of open) await this.#says(helper, await this.#left(helper));
  }

  /** What is left of a helper whose program is gone. It may have come to its end before that. */
  async #left(helper: string): Promise<Helped> {
    const { system } = this.#run;
    const { runs } = await system.call("run.list", {
      project_id: this.#run.grant.run.contract.project.project_id,
      since: this.#run.grant.run.created_at,
      limit: 500,
    });
    const run = runs.find(({ run_id }) => run_id === helper);
    const isDone = run?.state === "succeeded";
    return {
      run_id: run === undefined ? null : helper,
      answer: isDone ? await lastWords(system, run) : "",
      why: isDone ? null : "it was cut off, because the program was gone",
    };
  }

  async #says(helper: string, helped: Helped): Promise<void> {
    const { grant, tell } = this.#run;
    const text = `[the helper ${helper} has ended]\n${helpedText(helped)}`;
    const id = await this.#messages.helped(grant.run.run_id, helper, text);
    if (id !== null) this.#sent.push(id);
    await tell({
      type: "status",
      payload: {
        ...{ phase: HELPER_PHASE, change: "ends", below: helper },
        ...(helped.why === null ? {} : { why: oneLine(helped.why, MOST_QUESTION) }),
      },
    });
  }

  /** Those that still work beside the run are stopped, and what they have used is in the record then. */
  async settle(): Promise<void> {
    this.#stop.abort();
    await Promise.all(this.#beside.values());
  }

  async close(): Promise<void> {
    await this.settle();
    for (const id of this.#sent) await this.#messages.withdraw(id);
    this.#guard?.close();
  }

  /** How often a hook has said something about a helper. */
  get fired(): number {
    return this.#guard?.fired ?? 0;
  }

  async #answer(
    question: string,
    run_id: string,
    signal: AbortSignal,
    name?: string,
  ): Promise<Helped> {
    const by = name === undefined ? null : this.#one(name);
    const { around, worker } = this.#at;
    const planner = by?.model ?? worker;
    if (by !== null && planner !== worker) around.note(`the helper ${by.name} asks ${planner}`);
    const step = helperStep(this.#run.grant.run.contract, question, by);
    return this.#look(step, run_id, signal, {
      planner,
      ...(by === null || by.effort === null ? {} : { effort: by.effort }),
      ...(by === null || by.kinds === null ? {} : { kinds: by.kinds }),
    });
  }

  async #look(
    step: Step,
    run_id: string,
    signal: AbortSignal,
    { planner, effort, kinds, seesOnlyItsGoal, most = {} }: Looking,
  ): Promise<Helped> {
    const { system, tell, grant, guard } = this.#run;
    const lead = grant.run;
    const { around, env, worker } = this.#at;
    const leave = await this.#room.enter(signal);
    try {
      this.#opening ??= HelperGuard.open(guard);
      this.#guard = await this.#opening;
      const { caps, until } = await this.#share();
      const { outcome, why, answer, session_id } = await oneLook(
        {
          around: effort === undefined ? around : { ...around, effort },
          ...{ env, worker, planner, system, lead, tell },
          ...{ guard: this.#guard, caps: { ...caps, ...most }, until },
          ...(kinds === undefined ? {} : { kinds }),
          ...(seesOnlyItsGoal === undefined ? {} : { seesOnlyItsGoal }),
        },
        // Only whoever has another model than the run gets a choice of a model of its own.
        { ...step, role: planner === worker ? "worker" : "planner" },
        signal,
        run_id,
      );
      signal.throwIfAborted();
      return {
        run_id: session_id === null ? null : run_id,
        answer,
        why: outcome === "done" ? null : (why ?? "it has not come to its end").replaceAll("_", " "),
      };
    } finally {
      leave();
    }
  }

  #one(name: string): Described {
    const found = this.#described.find((one) => one.name === name);
    if (found !== undefined) return found;
    throw new ToolError("ERR_NO_HELPER", `helper: there is no helper ${name} in this run`, "none");
  }

  /** Two helpers at once never take more than half of what the run still has. */
  async #share(): Promise<{ caps: Partial<Caps>; until: number }> {
    const { system, grant, providerId } = this.#run;
    const { run_id, lease_epoch, contract } = grant.run;
    const { max_tokens, max_cost_usd, max_turns } = contract.caps;
    const wish = { run_id, lease_epoch, attempt: 0, provider_id: providerId, tokens_high: 0 };
    const { run } = await system.call("guards.check_budget", { ...wish, cost_usd_high: 0 });
    const tokens = run.reserved_tokens + run.settled_tokens + run.uncertain_tokens;
    const now = Date.now();
    const time = Math.min(
      HELPER_MS,
      ((endOf(grant.run) ?? Number.POSITIVE_INFINITY) - now) / SHARE,
    );
    return {
      until: now + Math.max(0, time),
      caps: {
        ...(max_tokens === undefined ? {} : { max_tokens: part(max_tokens - tokens) }),
        ...(max_cost_usd === undefined
          ? {}
          : { max_cost_usd: Math.max(0, max_cost_usd - run.cost_known_usd) / SHARE }),
        ...(max_turns === undefined
          ? {}
          : { max_turns: Math.min(max_turns, Math.max(FEWEST_TURNS, part(max_turns))) }),
      },
    };
  }
}

const part = (left: number): number => Math.max(1, Math.floor(left / SHARE));

/** Ends at once with the signal. */
const rest = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      done();
    };
    const timer = setTimeout(end, ms);
    if (signal.aborted) end();
    else signal.addEventListener("abort", end, { once: true });
  });
