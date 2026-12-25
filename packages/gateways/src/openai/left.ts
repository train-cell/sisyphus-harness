/**
 * Requests whose connection has ended (plan H9, D42). The official client hangs up when an answer takes longer than it wants to wait, and then
 * asks the same again by itself. The run can have changed files by then, so the wish is not done once more. An answer that was sent counts as
 * well: this side never hears whether anybody has read it. This is known as long as this program lives, for one hour and for the last 200
 * requests.
 */
import { createHash } from "node:crypto";
import type { Clock } from "@harness/cron";
import { ApiError } from "./errors.ts";
import type { Run } from "./follow.ts";

const MOST = 200;
const KEPT_MS = 3_600_000;

/** The last run that worked for the request. Or the error, when nobody knows whether one has begun. Or null: nothing has begun. */
export type Outcome = string | ApiError | null;

interface Left {
  readonly outcome: Promise<Outcome>;
  readonly since: number;
}

export class LeftRequests {
  readonly #clock: Clock;
  readonly #all = new Map<string, Left>();

  constructor(clock: Clock) {
    this.#clock = clock;
  }

  /** Who asks and every byte of the request, as a fingerprint. Neither the token nor a text of a conversation is kept. */
  static nameOf(token: string, body: Uint8Array): string {
    return createHash("sha256").update(token).update("\0").update(body).digest("hex");
  }

  /** The connection has just ended. `outcome` is there when the work for it has come to an end, and it never fails. */
  add(name: string, outcome: Promise<Outcome>): void {
    const left = { outcome, since: this.#clock.monotonicMs() };
    this.#all.delete(name);
    this.#all.set(name, left);
    for (const [oldest] of this.#all) {
      if (this.#all.size <= MOST) break;
      this.#all.delete(oldest);
    }
  }

  async outcomeOf(name: string): Promise<Outcome> {
    const left = this.#all.get(name);
    if (left === undefined || this.#clock.monotonicMs() - left.since >= KEPT_MS) return null;
    return left.outcome;
  }

  /** Somebody has wished the same anew and could not begin. When they try that again, it is the first time and no repeat. */
  forget(name: string): void {
    this.#all.delete(name);
  }
}

/** What a client hears that repeats a request by itself. */
export function alreadyBegun({ run_id, state }: Run, command: string): ApiError {
  return new ApiError({
    ...{ status: 409, code: "already_begun", hasBegun: true },
    message: `this request has begun the run ${run_id}: ${becameOf(state)}. It is not done a second time by itself. See what it did: ${command} watch ${run_id}`,
  });
}

function becameOf(state: Run["state"]): string {
  switch (state) {
    case "succeeded":
      return "it has reached its goal";
    case "cancelled":
      return "it was stopped before its end";
    case "failed":
    case "budget_exhausted":
      return "it ended without reaching its goal";
    default:
      return "it still works, or waits for a yes";
  }
}
