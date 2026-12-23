/**
 * When a request may start (plan 7.3). Agents that begin with the same prefix wait until the first of them has warmed the
 * cache, so the prefix is paid once. A server on this computer gets one request at a time, until a measurement says more.
 */
export interface Started {
  /** The first words of the answer are here, so the prefix is in the cache now. */
  warmed(): void;
  /** The request is over, however it ended. */
  done(): void;
}

export interface GateOptions {
  /** Requests at the same time. A local server has 1, unless its profile says more. */
  readonly width?: number;
}

export class StartGate {
  readonly #width: number;
  #running = 0;
  readonly #warm = new Set<string>();
  readonly #warming = new Set<string>();
  readonly #waiting: { readonly prefix: string; readonly go: () => void }[] = [];

  constructor(options: GateOptions = {}) {
    this.#width = options.width ?? 1;
    if (!Number.isInteger(this.#width) || this.#width < 1) {
      throw new RangeError("a gate lets at least one request through");
    }
  }

  /** Waits for the turn of a request. Whoever aborts before that gives the place to the next one. */
  async start(prefixSha256: string, signal?: AbortSignal): Promise<Started> {
    signal?.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const entry = { prefix: prefixSha256, go: () => leave(resolve) };
      const stop = () => {
        const at = this.#waiting.indexOf(entry);
        if (at === -1) return;
        this.#waiting.splice(at, 1);
        reject(signal?.reason);
      };
      const leave = (then: () => void) => {
        signal?.removeEventListener("abort", stop);
        then();
      };
      signal?.addEventListener("abort", stop, { once: true });
      this.#waiting.push(entry);
      this.#next();
    });
    let open = true;
    return {
      warmed: () => {
        if (!open || this.#warm.has(prefixSha256)) return;
        this.#warm.add(prefixSha256);
        this.#warming.delete(prefixSha256);
        this.#next();
      },
      done: () => {
        if (!open) return;
        open = false;
        this.#running -= 1;
        // When the first one failed before its first word, the next one is the first.
        this.#warming.delete(prefixSha256);
        this.#next();
      },
    };
  }

  /** A provider forgets a prefix after a while, and a changed prefix never comes back. */
  forget(prefixSha256: string): void {
    this.#warm.delete(prefixSha256);
  }

  #next(): void {
    while (this.#running < this.#width) {
      const at = this.#waiting.findIndex(({ prefix }) => !this.#warming.has(prefix));
      const [entry] = at === -1 ? [] : this.#waiting.splice(at, 1);
      if (entry === undefined) return;
      this.#running += 1;
      if (!this.#warm.has(entry.prefix)) this.#warming.add(entry.prefix);
      entry.go();
    }
  }
}
