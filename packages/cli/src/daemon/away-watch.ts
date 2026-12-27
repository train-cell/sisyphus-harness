/**
 * Away mode as the lasting program sees it (plan §14): the kernel ends it when the battery is low, and then this program says so to the person, once.
 * The person is not here, and the work that was promised will wait: that is worth a message. An end at its time, or by the person, is no news.
 */
import type { Call } from "@harness/cron";
import type { Machine } from "../away/words.ts";

export class AwayWatch {
  readonly #call: Call;
  readonly #tell: (since: string, machine: Machine) => Promise<unknown>;
  #since: string | null;

  /** `since`: what the program before this one has seen, so that an end between the two is told too. */
  constructor(
    call: Call,
    tell: (since: string, machine: Machine) => Promise<unknown>,
    since: string | null = null,
  ) {
    this.#call = call;
    this.#tell = tell;
    this.#since = since;
  }

  get since(): string | null {
    return this.#since;
  }

  async look(): Promise<void> {
    const { machine } = await this.#call("kernel.resource_status", {});
    const { is_on, since_utc, ended } = machine.away;
    if (is_on) {
      this.#since = since_utc;
      return;
    }
    // A message that cannot be left now is tried again at the next look: `#since` is still there.
    if (this.#since !== null && ended === "battery") await this.#tell(this.#since, machine);
    this.#since = null;
  }
}
