/**
 * What the lasting program does after a sleep (plan §13, "after sleep"), in this order: the channel is reached again and its uncertain deliveries are
 * looked up; then the jobs that were missed get their one look, each by its own policy; and then one summary says to the person what was skipped and
 * which questions have expired meanwhile. Until that is done the scheduler and the nightly work begin nothing, so a job never runs before the channel
 * that its answer goes to.
 *
 * A second sleep while this goes on is part of the same recovery: everything is done once more, and there is still one summary. A sleep in which nothing
 * was missed sends none, because a computer wakes up many times in a night and nobody wants to hear that nothing happened.
 *
 * What has begun is written into the state of the program first. So a program that is killed before the summary leaves it to the next one, and the outbox
 * of the kernel takes the same words about the same waking once.
 */
import type { Clock } from "@harness/cron";
import { type Away, SleepWatch } from "@harness/gateways";

/** What a look has seen when it came late. */
export type Seen = Away & { readonly kind: Woken["kind"] };

/** A question of a run that waited for the person. */
export interface OpenAsk {
  readonly approval_id: string;
  /** Null for a question that belongs to no run. */
  readonly run_id: string | null;
  readonly summary: string;
  readonly expires_at_utc: string;
}

/** A job of which moments were missed. `combined`: one run stands for them. */
export interface MissedJob {
  readonly name: string;
  readonly missed: number;
  readonly combined: boolean;
  /** The next moment on the clock of the job, or null. */
  readonly next: string | null;
  /** The rows of the kernel that say so. */
  readonly rows: readonly string[];
}

/** `off`: no channel is switched on. `not_reached`: it is on, and it goes on trying by itself. */
export type ChannelBack = "reached" | "not_reached" | "off";

/** The last waking, as the state of the program keeps it. */
export interface Woken {
  readonly kind: "sleep" | "clock";
  /** The last look before the sleep, and the first one after it. */
  readonly from: string;
  readonly at: string;
  readonly channel: ChannelBack | null;
  readonly skipped: readonly Omit<MissedJob, "rows">[];
  readonly expired: readonly string[];
  /** Everything is done, the summary too. */
  readonly is_done: boolean;
  /** Whether a message went to a channel. Without one the summary stands in the status only. */
  readonly is_sent: boolean;
}

export interface WakingPorts {
  readonly clock: Clock;
  readonly intervalMs: number;
  readonly lateMs: number;
  /** A sleep, or a jump of the clock, was seen now. */
  readonly onAway: (away: Seen, at: string) => void;
  /** Reaches the channel again and lets it look up what is uncertain. It comes back in a time that it knows itself. */
  readonly channels: (sleptMs: number) => Promise<ChannelBack>;
  /** One look at the jobs. It says nothing about what it skips: the summary does. */
  readonly jobs: () => Promise<void>;
  /** The jobs of which moments were decided as missed at this time or later, without the rows that a summary has told. */
  readonly missedSince: (since: string, told: ReadonlySet<string>) => Promise<readonly MissedJob[]>;
  /** Those of these questions that nobody has answered in their time, as the kernel knows it. */
  readonly expired: (asks: readonly OpenAsk[]) => Promise<readonly OpenAsk[]>;
  /** Sends the summary, once for the same words about the same waking. False when no channel is on. */
  readonly tell: (woken: Woken) => Promise<boolean>;
  /** `woken` has changed: it is written down before anything else happens. */
  readonly keep: (woken: Woken) => void;
  /** A step that failed. The others go on: a channel that is broken keeps no job waiting. */
  readonly onProblem: (step: string, error: unknown) => void;
}

export class Waking {
  readonly #ports: WakingPorts;
  readonly #watch: SleepWatch;
  #lastLook: string;
  /** The questions that waited at the last look. The kernel lists only the open ones, so what has expired is known by what was there before. */
  #open: readonly OpenAsk[] = [];
  #woken: Woken | null;
  #asks: OpenAsk[] = [];
  #sleptMs = 0;
  #isAgain = false;
  #isStopped = false;
  #running: Promise<void> | undefined;
  /** What a summary has told. A second sleep may begin before the next look, and then its stretch begins before the first summary. */
  readonly #told = new Set<string>();

  /** `before` is the last waking that the program before this one has written down. */
  constructor(ports: WakingPorts, before: Woken | null = null) {
    this.#ports = ports;
    const { clock, intervalMs, lateMs } = ports;
    this.#watch = new SleepWatch(clock, { intervalMs, lateMs });
    this.#lastLook = clock.now().toISOString();
    this.#woken = before;
    if (before !== null && !before.is_done) this.#begin();
  }

  get woken(): Woken | null {
    return this.#woken;
  }

  get isBusy(): boolean {
    return this.#running !== undefined;
  }

  /** Whether the computer slept since the last look, whoever asks first. When it did, the recovery has begun when this comes back. */
  look(): Away {
    const away = this.#watch.look();
    const from = this.#lastLook;
    const at = this.#ports.clock.now().toISOString();
    this.#lastLook = at;
    if (away.kind === "none" || this.#isStopped) return away;
    this.#ports.onAway({ ...away, kind: away.kind }, at);
    this.#sleptMs += away.ms;
    const gone = this.#open.filter(({ expires_at_utc }) => expires_at_utc <= at);
    this.#asks.push(...gone);
    this.#open = this.#open.filter((ask) => !gone.includes(ask));
    if (this.#running !== undefined) {
      this.#isAgain = true;
      this.#keep({ expired: this.#asks.map(({ summary }) => summary) });
      return away;
    }
    this.#keep({
      ...{ kind: away.kind, from, at, channel: null, skipped: [], is_done: false, is_sent: false },
      expired: this.#asks.map(({ summary }) => summary),
    });
    this.#begin();
    return away;
  }

  /** What waits for the person now. A question that is gone before its time was answered, and nobody has to hear of it. */
  remember(open: readonly OpenAsk[]): void {
    this.#open = open;
  }

  /** Comes back when nothing of a recovery is left to do. */
  async settled(): Promise<void> {
    while (this.#running !== undefined) await this.#running;
  }

  /** Begins nothing more. What is not done is left to the next program. */
  async stop(): Promise<void> {
    this.#isStopped = true;
    await this.#running;
  }

  #keep(change: Partial<Woken>): void {
    this.#woken = { ...(this.#woken as Woken), ...change };
    this.#ports.keep(this.#woken);
  }

  #begin(): void {
    this.#running = this.#recover().finally(() => {
      this.#running = undefined;
    });
  }

  async #step<T>(name: string, act: () => Promise<T>, instead: T): Promise<T> {
    try {
      return await act();
    } catch (error) {
      this.#ports.onProblem(name, error);
      return instead;
    }
  }

  async #recover(): Promise<void> {
    const ports = this.#ports;
    // The caller goes on first, so that two looks of the same moment see one recovery.
    await Promise.resolve();
    const { from, at } = this.#woken as Woken;
    do {
      this.#isAgain = false;
      const slept = this.#sleptMs;
      this.#sleptMs = 0;
      const channel = await this.#step("channels", () => ports.channels(slept), "not_reached");
      if (this.#isStopped) return;
      this.#keep({ channel });
      await this.#step("jobs", ports.jobs, undefined);
      if (this.#isStopped) return;
    } while (this.#isAgain);
    // A look that went on while the computer slept has decided its moments before `at`. A clock that went back puts `at` before `from`.
    const since = Date.parse(from) < Date.parse(at) ? from : at;
    const missed = await this.#step("missed", () => ports.missedSince(since, this.#told), []);
    const asks = this.#asks;
    if (asks.length > 0) {
      const expired = await this.#step("questions", () => ports.expired(asks), asks);
      this.#keep({ expired: expired.map(({ summary }) => summary) });
    }
    this.#asks = [];
    this.#keep({ skipped: missed.map(({ rows: _, ...job }) => job) });
    const woken = this.#woken as Woken;
    let is_sent = false;
    if (woken.skipped.length + woken.expired.length > 0) {
      try {
        is_sent = await ports.tell(woken);
      } catch (error) {
        // It is not done, so the next program tells it. Until then it stands in the status.
        ports.onProblem("tell", error);
        return;
      }
    }
    for (const row of missed.flatMap(({ rows }) => rows)) this.#told.add(row);
    this.#keep({ is_done: true, is_sent });
  }
}
