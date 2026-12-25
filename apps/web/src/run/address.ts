/** Which view the address names. The page has two of them, so it needs no router. */
import { useSyncExternalStore } from "react";

const MOVED = "moved";
/** The same rule as in the server. */
const RUN = /^\/runs\/([A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const isRunId = (typed: string): boolean => ID.test(typed);
export const runPath = (runId: string): string => `/runs/${runId}`;

function listen(onChange: () => void): () => void {
  addEventListener("popstate", onChange);
  addEventListener(MOVED, onChange);
  return () => {
    removeEventListener("popstate", onChange);
    removeEventListener(MOVED, onChange);
  };
}

/** The run in the address, or null on the first page. */
export function useRunId(): string | null {
  const path = useSyncExternalStore(listen, () => location.pathname);
  return RUN.exec(path)?.[1] ?? null;
}

export function go(path: string): void {
  history.pushState(null, "", path);
  dispatchEvent(new Event(MOVED));
  scrollTo(0, 0);
}
