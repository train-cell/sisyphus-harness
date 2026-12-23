/**
 * The language servers of one run. Each starts when it is needed for the first time. One that has ended, because nobody asked
 * it for a while or because it broke, starts again, but not for ever.
 */
import { type Clock, systemClock } from "@harness/runtime";
import { codeOf, messageOf } from "../errors.ts";
import type { CodeAccess } from "./access.ts";
import { LanguageServer } from "./language-server.ts";

const MOST_STARTS = 5;
const STARTS_WITHIN_MS = 10 * 60_000;
/** The owner has set up none for this language, or does not trust this project. That stays so for the run. */
const NONE: readonly string[] = ["ERR_NOT_FOUND", "ERR_FOLDER_UNTRUSTED", "ERR_SETTINGS_INVALID"];

interface Seat {
  server: Promise<LanguageServer> | null;
  readonly starts: number[];
  /** Why there will be none in this run. */
  never: string | null;
}

export class LanguageServers {
  readonly #code: Pick<CodeAccess, "openServer">;
  readonly #root: string;
  readonly #clock: Clock;
  readonly #seats = new Map<string, Seat>();
  #isClosed = false;

  constructor(code: Pick<CodeAccess, "openServer">, root: string, clock: Clock = systemClock) {
    this.#code = code;
    this.#root = root;
    this.#clock = clock;
  }

  /** The server for a language, or null when this run has none. Throws when it does not start. */
  async get(name: string): Promise<LanguageServer | null> {
    const seat = this.#seats.get(name) ?? { server: null, starts: [], never: null };
    this.#seats.set(name, seat);
    if (seat.never !== null || this.#isClosed) return null;
    if (seat.server !== null) {
      const running = await seat.server.catch(() => null); // intentionally ignored: whoever started it was told
      if (running !== null && running.ended === null) return running;
      seat.server = null;
    }
    const now = this.#clock.now();
    while ((seat.starts[0] ?? now) < now - STARTS_WITHIN_MS) seat.starts.shift();
    if (seat.starts.length >= MOST_STARTS) {
      seat.never = `it has ended ${MOST_STARTS} times in ${STARTS_WITHIN_MS / 60_000} minutes`;
      return null;
    }
    seat.starts.push(now);
    seat.server = this.#start(name);
    try {
      return await seat.server;
    } catch (error) {
      if (!NONE.includes(codeOf(error, ""))) throw error;
      seat.never = messageOf(error);
      return null;
    }
  }

  /** For people: why a language has no server in this run. */
  missing(): { readonly language: string; readonly why: string }[] {
    return [...this.#seats].flatMap(([language, { never }]) =>
      never === null ? [] : [{ language, why: never }],
    );
  }

  async close(): Promise<void> {
    this.#isClosed = true;
    const ends = [...this.#seats.values()].map(async ({ server }) => {
      const running = await server?.catch(() => null); // intentionally ignored: it never ran
      await running?.close();
    });
    await Promise.all(ends);
  }

  async #start(name: string): Promise<LanguageServer> {
    const line = await this.#code.openServer(name);
    const server = await LanguageServer.start(line, this.#root, this.#clock);
    if (this.#isClosed) await server.close();
    return server;
  }
}
