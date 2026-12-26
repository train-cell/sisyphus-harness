/** Reads one answer of the server again and again, while the screen is open. A withdrawn phone is told so, once, and the reads stop. */
import { useEffect, useState } from "react";
import { call, isWithdrawn } from "./api.ts";
import { useLive } from "./context.ts";

interface Polled<T> {
  readonly data: T | undefined;
  readonly failure: unknown;
  readonly reload: () => void;
}

export function usePolled<T>(path: string, everyMs: number): Polled<T> {
  const { withdrawn, reportLink } = useLive();
  const [state, setState] = useState<{ readonly data?: T; readonly failure?: unknown }>({});
  const [again, setAgain] = useState(0);

  // `again` is not read in here: a change of it starts the reading again, which is what `reload` asks for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is the trigger of `reload`
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const look = async (): Promise<void> => {
      try {
        const data = await call<T>("GET", path, undefined, controller.signal);
        if (alive) {
          setState({ data });
          reportLink(true);
        }
      } catch (failure) {
        if (!alive) return;
        if (isWithdrawn(failure)) {
          withdrawn("signedOut");
          return;
        }
        setState((before) => ({ ...before, failure }));
        reportLink(false);
      }
      if (alive && everyMs > 0) timer = setTimeout(() => void look(), everyMs);
    };
    void look();
    return () => {
      alive = false;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [path, everyMs, again, withdrawn, reportLink]);

  return {
    data: state.data,
    failure: state.failure,
    reload: () => setAgain((n) => n + 1),
  };
}
