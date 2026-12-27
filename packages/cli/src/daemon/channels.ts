/**
 * The channels that the lasting program keeps (plan §13, point 4). While a channel is switched on, the program runs the `gateway` program
 * as its child, starts it again after an exit with growing pauses, and ends it when the switch goes off or the program stops. A run that
 * lasted the most pause or more starts the pauses again, so one bad hour does not keep the program waiting for good.
 */
import type { ChildProcess } from "node:child_process";
import { askToWake } from "./wake-message.ts";
import type { ChannelBack } from "./waking.ts";

export interface PauseRule {
  readonly firstMs: number;
  readonly mostMs: number;
  /** A number from 0 to 1: the random part of a pause, 0.5 for none. */
  readonly random: () => number;
}

/** The pause before the start that follows `attempt` starts which ended. It doubles from firstMs up to mostMs, with a part of ±20 %. */
export function pauseFor(attempt: number, rule: PauseRule): number {
  const grown = Math.min(rule.mostMs, rule.firstMs * 2 ** Math.max(0, attempt - 1));
  return Math.round(grown * (0.8 + 0.4 * rule.random()));
}

export interface ChannelState {
  readonly running: boolean;
  readonly pid: number | null;
  /** The starts since the last long run. */
  readonly attempts: number;
  readonly pause_ms: number;
  readonly next_at: string | null;
  /** When the program last ended, by itself or by a stop of the switch. Null until one did. */
  readonly last_end: string | null;
}

export interface KeeperOptions {
  /** Whether the switch of the channel is on now. */
  readonly isOn: () => Promise<boolean>;
  readonly start: () => ChildProcess;
  readonly rule: PauseRule;
  /** A run this long or longer starts the pauses again. */
  readonly longRunMs: number;
  /** How long a stopping program has to end before it is killed. */
  readonly endWithinMs?: number;
  readonly now?: () => number;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class ChannelKeeper {
  readonly #options: KeeperOptions;
  #child: ChildProcess | null = null;
  #started = 0;
  #attempts = 0;
  #pauseMs = 0;
  #nextAt = 0;
  #lastEnd: number | null = null;
  #isClosed = false;

  constructor(options: KeeperOptions) {
    this.#options = options;
  }

  #now(): number {
    return this.#options.now?.() ?? Date.now();
  }

  /** One look: a switch that is on starts the program when it is not running and the pause is over; a switch that is off ends it. */
  async look(): Promise<void> {
    if (!(await this.#options.isOn())) {
      await this.end();
      return;
    }
    // The program may have ended while the kernel was asked. A channel that starts now would be ended by nobody.
    if (this.#isClosed || this.#child !== null || this.#now() < this.#nextAt) return;
    this.#attempts += 1;
    this.#nextAt = 0;
    this.#started = this.#now();
    const child = this.#options.start();
    this.#child = child;
    // A program that cannot start sends `error` and no `exit`: it counts as an end too, or the program would fall over.
    const ends = () => {
      if (this.#child === child) this.#exited();
    };
    child.once("error", ends);
    child.once("exit", ends);
  }

  /**
   * After a sleep: the program reaches its channel again and looks up what is uncertain, and it says when that is done. After `withinMs` nobody
   * waits for it any more, and it goes on by itself. A program that was waiting for its next start begins now: what went wrong before the sleep
   * says nothing about the computer that is awake.
   */
  async wake(sleptMs: number, withinMs: number): Promise<ChannelBack> {
    if (!(await this.#options.isOn())) return "off";
    if (this.#child === null) {
      this.#nextAt = 0;
      await this.look();
    }
    const child = this.#child;
    if (child === null) return "not_reached";
    return (await askToWake(child, sleptMs, withinMs)) ? "reached" : "not_reached";
  }

  #exited(): void {
    this.#lastEnd = this.#now();
    if (this.#now() - this.#started >= this.#options.longRunMs) this.#attempts = 1;
    this.#child = null;
    this.#pauseMs = pauseFor(this.#attempts, this.#options.rule);
    this.#nextAt = this.#now() + this.#pauseMs;
  }

  /** Ends the program when it runs: a stop, then a kill if it does not end in time. Its next start is not paused. */
  async end(): Promise<void> {
    const child = this.#child;
    if (child === null) return;
    const exited = new Promise<void>((done) => {
      child.once("exit", () => done());
      child.once("error", () => done());
    });
    child.kill("SIGTERM");
    const within = this.#options.endWithinMs ?? 5_000;
    const ended = await Promise.race([exited.then(() => true), sleep(within).then(() => false)]);
    if (!ended) child.kill("SIGKILL");
    await exited;
    this.#nextAt = 0;
    this.#attempts = 0;
    this.#pauseMs = 0;
  }

  /** Ends the program for good: a look or a wake that has begun before starts none any more. */
  async close(): Promise<void> {
    this.#isClosed = true;
    await this.end();
  }

  state(): ChannelState {
    return {
      running: this.#child !== null,
      pid: this.#child?.pid ?? null,
      attempts: this.#attempts,
      pause_ms: this.#pauseMs,
      next_at: this.#nextAt > 0 ? new Date(this.#nextAt).toISOString() : null,
      last_end: this.#lastEnd === null ? null : new Date(this.#lastEnd).toISOString(),
    };
  }
}
