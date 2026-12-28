/**
 * The MCP servers of a task while it works (plan M8.2, H4): those of its run, of every agent below it, and of whoever takes it over. The
 * person switches one for all of them, and one that begins later has it as the person left it. When the task has ended there are none.
 */
import type { McpServers, ServerStatus } from "@harness/mcp";
import type { Outcome } from "@harness/tools";

export class TaskServers {
  readonly #off: Set<string>;
  readonly #runs = new Set<McpServers>();

  constructor(off: readonly string[] = []) {
    this.#off = new Set(off);
  }

  /** The names that are off for the whole task, whether a run has such a server or not. */
  get off(): readonly string[] {
    return [...this.#off];
  }

  /** A run has these from now on, until it calls what this gives back. */
  add(servers: McpServers): () => void {
    this.#runs.add(servers);
    return () => void this.#runs.delete(servers);
  }

  /** Every server of the task once, as the run has it that began first. */
  status(): readonly ServerStatus[] {
    const found = new Map<string, ServerStatus>();
    for (const servers of this.#runs)
      for (const one of servers.status()) if (!found.has(one.name)) found.set(one.name, one);
    return [...found.values()];
  }

  /** Null when no run of the task has this server. It stays as the person wants it for the runs that begin later. */
  async setOn(name: string, on: boolean, signal: AbortSignal): Promise<Outcome | null> {
    if (on) this.#off.delete(name);
    else this.#off.add(name);
    return this.#inEach(name, (servers) => servers.setOn(name, on, signal));
  }

  /** Connects anew, in each run that has it. Each start is asked for. Null when no run of the task has it. */
  again(name: string, signal: AbortSignal): Promise<Outcome | null> {
    return this.#inEach(name, (servers) => servers.again(name, signal));
  }

  /** The servers of the run that has this one, for a question about it. */
  of(name: string): McpServers | null {
    return [...this.#runs].find((servers) => has(servers, name)) ?? null;
  }

  /** What went wrong in one of them says more than what went well in the others. */
  async #inEach(
    name: string,
    act: (servers: McpServers) => Promise<Outcome>,
  ): Promise<Outcome | null> {
    const theirs = [...this.#runs].filter((servers) => has(servers, name));
    const ends = await Promise.all(theirs.map(act));
    return ends.find(({ ok }) => !ok) ?? ends[0] ?? null;
  }
}

const has = (servers: McpServers, name: string): boolean =>
  servers.status().some((one) => one.name === name);
