/** The agents that a run asks a question while it works. Each one is a run below it that reads and changes nothing. */
import { helperStep, Room } from "@harness/orchestrator";
import { type Beside, type RunGrant, SessionMessages } from "@harness/runtime";
import { HELPER_MS, type Helped, type HelperDesk, helpedText, ToolError } from "@harness/tools";
import { oneLine } from "@harness/tools/text";
import { messageOf } from "../cause.ts";
import { eventsOf } from "../runs.ts";
import { newRunId } from "../work/begin.ts";
import type { Caps } from "../work/budget.ts";
import { lastWords } from "../work/last-words.ts";
import { type GuardOptions, HelperGuard } from "./guard.ts";
import type { HandsOptions } from "./hands.ts";
import { endOf, oneLook } from "./one-look.ts";

const MOST_AT_ONCE = 2;
/** So many may work beside the run or wait for their turn. Whoever asks for more has not thought about what it needs. */
const MOST_BESIDE = 4;
/** So much of what is left one helper may use at most. */
const SHARE = 4;
/** A helper that may not even read something and then answer is of no use. */
const FEWEST_TURNS = 3;
/** So long nobody looks whether the person has said something, while the run waits for a helper. */
const MOMENT_MS = 500;
const MOST_QUESTION = 200;
/** In the record of the run that asks: which helpers work beside it, and which have said their word. */
export const HELPER_PHASE = "helper";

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

export class Helpers implements HelperDesk, Beside {
  readonly #run: HelpersRun;
  readonly #at: Pick<HandsOptions, "around" | "env" | "worker">;
  readonly #room = new Room(MOST_AT_ONCE);
  readonly #messages: SessionMessages;
  /** Those that work beside the run, each until its answer is written down. */
  readonly #beside = new Map<string, Promise<void>>();
  readonly #stop = new AbortController();
  /** Answers that were written down here. One that the run did not read before its end is of no use to anybody. */
  readonly #sent: string[] = [];
  #opening: Promise<HelperGuard> | null = null;
  #guard: HelperGuard | null = null;

  constructor(run: HelpersRun, at: Pick<HandsOptions, "around" | "env" | "worker">) {
    this.#run = run;
    this.#at = at;
    this.#messages = new SessionMessages(run.system, run.grant.run.session_id, run.redact);
  }

  ask(question: string, signal: AbortSignal): Promise<Helped> {
    return this.#answer(question, newRunId(), signal);
  }

  async begin(question: string): Promise<string> {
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
      const helped = await this.#answer(question, run_id, stop).catch(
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

  async #answer(question: string, run_id: string, signal: AbortSignal): Promise<Helped> {
    const { system, tell, grant, guard } = this.#run;
    const lead = grant.run;
    const leave = await this.#room.enter(signal);
    try {
      this.#opening ??= HelperGuard.open(guard);
      this.#guard = await this.#opening;
      const { caps, until } = await this.#share();
      const { outcome, why, answer, session_id } = await oneLook(
        {
          ...{ ...this.#at, planner: this.#at.worker, system, lead, tell },
          ...{ guard: this.#guard, caps, until },
        },
        helperStep(lead.contract, question),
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
