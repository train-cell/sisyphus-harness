/** Reads one answer of the server again and again, while the screen is open. A withdrawn phone is told so, once, and the reads stop. */
import { useEffect, useState } from "react";
import { call, isWithdrawn, PhoneFailed } from "./api.ts";
import { useLive } from "./context.ts";
import type { Words } from "./words.ts";

/** Too many requests in one minute. The server is there and the data are too, so the page waits this long and says nothing. */
const TOO_MANY = 429;
const TOO_MANY_WAIT_MS = 15_000;

/** Why something was not read: the server answered and could not, or nobody answered. */
export const whyNotRead = (failure: unknown, words: Words): string =>
  failure instanceof PhoneFailed ? words.statusFailed : words.readFailed;

export interface Polled<T> {
  readonly data: T | undefined;
  /** What went wrong at the last look. The data are then the ones of an earlier look. */
  readonly failure: unknown;
  readonly reload: () => void;
}

interface Kept<T> {
  readonly path: string | null;
  readonly data?: T;
  readonly failure?: unknown;
}

/** `path` null: there is nothing to read yet. */
export function usePolled<T>(path: string | null, everyMs: number): Polled<T> {
  const { withdrawn, reportLink } = useLive();
  const [state, setState] = useState<Kept<T>>({ path });
  const [again, setAgain] = useState(0);

  // `again` is not read in here: a change of it starts the reading again, which is what `reload` asks for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is the trigger of `reload`
  useEffect(() => {
    if (path === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const look = async (): Promise<void> => {
      let wait = everyMs;
      try {
        const data = await call<T>("GET", path, undefined, controller.signal);
        if (!alive) return;
        setState({ path, data });
        reportLink(true);
      } catch (failure) {
        if (!alive) return;
        if (isWithdrawn(failure)) {
          withdrawn("signedOut");
          return;
        }
        // A refusal is an answer: the line is there.
        reportLink(failure instanceof PhoneFailed);
        if (failure instanceof PhoneFailed && failure.status === TOO_MANY) wait = TOO_MANY_WAIT_MS;
        else
          setState((before) => (before.path === path ? { ...before, failure } : { path, failure }));
      }
      if (alive && wait > 0) timer = setTimeout(next, wait);
    };
    // A phone in a pocket reads nothing. It looks again when somebody takes it out.
    const next = (): void => {
      if (document.visibilityState !== "hidden") void look();
    };
    void look();
    // A phone that comes back out of a pocket, or whose line is back, looks at once and not at the end of its wait.
    const back = (): void => {
      if (document.visibilityState === "visible") setAgain((n) => n + 1);
    };
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      alive = false;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [path, everyMs, again, withdrawn, reportLink]);

  // What was read for another address says nothing about this one.
  const isOwn = state.path === path;
  return {
    data: isOwn ? state.data : undefined,
    failure: isOwn ? state.failure : undefined,
    reload: () => setAgain((n) => n + 1),
  };
}
