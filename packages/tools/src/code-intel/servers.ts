/**
 * The language servers of one run. Each starts when it is needed for the first time. One that has ended, because nobody asked
 * it for a while or because it broke, starts again, but not for ever.
 */
import { type Clock, systemClock } from "@harness/runtime";
import { codeOf, messageOf, ToolError } from "../errors.ts";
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
  /** There was one, or the owner has set one up that does not start. */
  wasThere: boolean;
  /** Up to here the server knows what has happened to the files. */
  mark: string | null;
}

type Code = Pick<CodeAccess, "openServer" | "changes">;

export class LanguageServers {
  readonly #code: Code;
  readonly #root: string;
  readonly #clock: Clock;
  readonly #seats = new Map<string, Seat>();
  /** The end of the run. One that is still starting hears of it too: a silent one would hold up everybody for a minute. */
  readonly #closing = new AbortController();

  constructor(code: Code, root: string, clock: Clock = systemClock) {
    this.#code = code;
    this.#root = root;
    this.#clock = clock;
  }

  /**
   * The server for a language, or null when this run has none. Throws when it does not start. It has heard of every file that
   * anybody has changed until now.
   */
  async get(name: string, signal: AbortSignal): Promise<LanguageServer | null> {
    const fresh = { server: null, starts: [], never: null, wasThere: false, mark: null };
    const seat: Seat = this.#seats.get(name) ?? fresh;
    this.#seats.set(name, seat);
    // Each turn but the last one uses up a start, so this ends.
    while (seat.never === null && !this.#closing.signal.aborted) {
      const { server } = seat;
      if (server === null) {
        const started = this.#begin(name, seat);
        return started === null ? null : await this.#ready(seat, started, signal);
      }
      const running = await this.#ready(seat, server, signal);
      if (running === null) return null;
      if (running.ended === null && (await this.#tell(seat, running, signal))) return running;
      // Somebody else who saw the same end has perhaps started the next one already.
      if (seat.server === server) seat.server = null;
    }
    return null;
  }

  /** Why a language has no server in this run. `isBroken` when there was one, so that its silence is no good news. */
  missing(): { readonly language: string; readonly why: string; readonly isBroken: boolean }[] {
    return [...this.#seats].flatMap(([language, { never, wasThere }]) =>
      never === null ? [] : [{ language, why: never, isBroken: wasThere }],
    );
  }

  async close(): Promise<void> {
    this.#closing.abort();
    const ends = [...this.#seats.values()].map(async ({ server }) => {
      const running = await server?.catch(() => null); // intentionally ignored: it never ran
      await running?.close();
    });
    await Promise.all(ends);
  }

  /** Tells a server what has changed. False when nobody knows that: then only a new server is right again. */
  async #tell(seat: Seat, server: LanguageServer, signal: AbortSignal): Promise<boolean> {
    try {
      const { is_known, files, mark } = await this.#code.changes(seat.mark, signal);
      if (is_known) {
        server.moved(files);
        seat.mark = mark;
        return true;
      }
    } catch (error) {
      if (signal.aborted) throw error;
      // intentionally ignored: not knowing is an answer here, and the server below pays for it
    }
    await server.close();
    return false;
  }

  /**
   * One start for everybody who asks meanwhile, so it is in its seat before anybody else can look. It belongs to none of them: whoever
   * is stopped leaves, and it goes on. Null when it has ended too often.
   */
  #begin(name: string, seat: Seat): Promise<LanguageServer> | null {
    const now = this.#clock.now();
    while ((seat.starts[0] ?? now) < now - STARTS_WITHIN_MS) seat.starts.shift();
    if (seat.starts.length >= MOST_STARTS) {
      seat.never = `it has ended ${MOST_STARTS} times in ${STARTS_WITHIN_MS / 60_000} minutes`;
      seat.wasThere = true;
      return null;
    }
    seat.starts.push(now);
    const server = this.#start(name, seat);
    seat.server = server;
    server.catch(() => {
      // intentionally ignored: everybody who waits for it is told. The next one who asks tries again.
      if (seat.server === server) seat.server = null;
    });
    return server;
  }

  /** The server when it has started, or null when this run has none. */
  async #ready(
    seat: Seat,
    server: Promise<LanguageServer>,
    signal: AbortSignal,
  ): Promise<LanguageServer | null> {
    const stop = Promise.withResolvers<never>();
    const onAbort = () => stop.reject(new ToolError("ERR_TOOL_STOPPED", "it was stopped", "none"));
    if (signal.aborted) onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([stop.promise, server]);
    } catch (error) {
      if (signal.aborted || seat.never === null) throw error;
      return null;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  async #start(name: string, seat: Seat): Promise<LanguageServer> {
    try {
      // Taken before the server reads anything, so that it hears of a change twice rather than never.
      seat.mark = await this.#mark();
      const line = await this.#code.openServer(name);
      const { signal } = this.#closing;
      const server = await LanguageServer.start(line, this.#root, this.#clock, signal);
      seat.wasThere = true;
      return server;
    } catch (error) {
      if (NONE.includes(codeOf(error, ""))) seat.never = messageOf(error);
      throw error;
    }
  }

  async #mark(): Promise<string | null> {
    try {
      return (await this.#code.changes(null, new AbortController().signal)).mark;
    } catch {
      // intentionally ignored: without a mark the next question starts the server again
      return null;
    }
  }
}
