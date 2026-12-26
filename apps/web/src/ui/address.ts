/** The address of the page. The server gives the same page for all of them, and which view it is stands in the address. */
import type { MouseEvent } from "react";
import { useSyncExternalStore } from "react";

const MOVED = "moved";
/** The same rule as in the server. */
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export const isRunId = (typed: string): boolean => ID.test(typed);
export const runPath = (runId: string): string => `/runs/${runId}`;
export const changePath = (changeId: string): string => `/learn/changes/${changeId}`;

/** Where the whole evidence of a question stands: its run, or the change of the harness that it is about. */
export function questionPath({
  run_id,
  change_id,
}: {
  readonly run_id?: string | undefined;
  readonly change_id: string | null;
}): string | null {
  if (change_id !== null) return changePath(change_id);
  return run_id === undefined ? null : runPath(run_id);
}

function listen(onChange: () => void): () => void {
  addEventListener("popstate", onChange);
  addEventListener(MOVED, onChange);
  return () => {
    removeEventListener("popstate", onChange);
    removeEventListener(MOVED, onChange);
  };
}

export const usePath = (): string => useSyncExternalStore(listen, () => location.pathname);

/** The address behind `#` as it is now. A change of it, by a link or by "back", shows at once. */
export const useHash = (): string => useSyncExternalStore(listen, () => location.hash);

type Named = "file" | "run";

/** What the address names behind the sign that no browser sends to a server. */
export const useNamed = (name: Named): string | null =>
  useSyncExternalStore(listen, () => {
    const begin = `#${name}=`;
    if (!location.hash.startsWith(begin)) return null;
    try {
      return decodeURIComponent(location.hash.slice(begin.length));
    } catch {
      // intentionally ignored: somebody has written the address by hand, and it names nothing
      return null;
    }
  });
export const pathTo = (page: string, name: Named, value: string): string =>
  `${page}#${name}=${encodeURIComponent(value).replaceAll("%2F", "/")}`;

/** The parts of an address. `/` has none. */
export const partsOf = (path: string): readonly string[] =>
  path.split("/").filter((part) => part !== "");

export function go(path: string): void {
  history.pushState(null, "", path);
  dispatchEvent(new Event(MOVED));
  scrollTo(0, 0);
}

/** The address says something else, and the person has not gone anywhere: "back" leads to the page before. */
export function rename(path: string): void {
  history.replaceState(null, "", path);
  dispatchEvent(new Event(MOVED));
}

/** What a link of the page needs. With a key held down the browser does what it always does, for example another tab. */
export const linkTo = (path: string, onGone?: () => void) => ({
  href: path,
  onClick: (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(path);
    onGone?.();
  },
});
