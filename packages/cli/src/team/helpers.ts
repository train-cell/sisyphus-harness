/** The agents that a run asks a question while it works. Each one is a run below it that reads and changes nothing. */
import { helperStep, Room } from "@harness/orchestrator";
import type { RunGrant } from "@harness/runtime";
import { HELPER_MS, type Helped, type HelperDesk } from "@harness/tools";
import { newRunId } from "../work/begin.ts";
import type { Caps } from "../work/budget.ts";
import { type GuardOptions, HelperGuard } from "./guard.ts";
import type { HandsOptions } from "./hands.ts";
import { endOf, oneLook } from "./one-look.ts";

const MOST_AT_ONCE = 2;
/** So much of what is left one helper may use at most. */
const SHARE = 4;
/** A helper that may not even read something and then answer is of no use. */
const FEWEST_TURNS = 3;

/** What the run that asks has open already. */
export interface HelpersRun extends Pick<HandsOptions, "system" | "tell"> {
  readonly grant: RunGrant;
  readonly guard: GuardOptions;
  readonly providerId: string;
}

export class Helpers implements HelperDesk {
  readonly #run: HelpersRun;
  readonly #at: Pick<HandsOptions, "around" | "env" | "worker">;
  readonly #room = new Room(MOST_AT_ONCE);
  #opening: Promise<HelperGuard> | null = null;
  #guard: HelperGuard | null = null;

  constructor(run: HelpersRun, at: Pick<HandsOptions, "around" | "env" | "worker">) {
    this.#run = run;
    this.#at = at;
  }

  async ask(question: string, signal: AbortSignal): Promise<Helped> {
    const { system, tell, grant, guard } = this.#run;
    const lead = grant.run;
    const leave = await this.#room.enter(signal);
    try {
      this.#opening ??= HelperGuard.open(guard);
      this.#guard = await this.#opening;
      const run_id = newRunId();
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

  close(): void {
    this.#guard?.close();
  }

  /** How often a hook has said something about a helper. */
  get fired(): number {
    return this.#guard?.fired ?? 0;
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
