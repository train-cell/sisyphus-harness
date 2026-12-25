/** Which runs stand beside each other (plan H13 "Studio modules"). It is only about this window of the browser, so only the browser keeps it. */
import { create } from "zustand";
import { isRunId } from "../../ui/address.ts";

/** The plan's number: with more of them nobody follows any one. */
export const MOST_PANES = 4;

export interface PaneAt {
  /** It stays the same while the pane shows one run after the other. */
  readonly key: number;
  /** Null: nobody has chosen yet what stands there. */
  readonly runId: string | null;
}

interface Split {
  readonly panes: readonly PaneAt[];
  /** One more pane, when there is room. A run that already stands somewhere does not stand there twice. */
  readonly add: (runId: string | null) => void;
  readonly put: (key: number, runId: string | null) => void;
  readonly close: (key: number) => void;
}

const KEPT = "split";

/** What was there at the last time. What nobody here has written counts as nothing. */
function kept(): readonly (string | null)[] {
  try {
    const all: unknown = JSON.parse(localStorage.getItem(KEPT) ?? "[]");
    if (!Array.isArray(all)) return [];
    const runs = all.filter((one) => one === null || (typeof one === "string" && isRunId(one)));
    return runs.slice(0, MOST_PANES);
  } catch {
    // intentionally ignored: without a kept choice the page begins with empty panes
    return [];
  }
}

function keep(panes: readonly PaneAt[]): void {
  try {
    localStorage.setItem(KEPT, JSON.stringify(panes.map(({ runId }) => runId)));
  } catch {
    // intentionally ignored: the choice holds for this page, and only the next one does not know it
  }
}

let last = 0;
const paneOf = (runId: string | null): PaneAt => {
  last += 1;
  return { key: last, runId };
};
const begun = kept();

export const useWorkspaceSplitStore = create<Split>()((set, get) => {
  const change = (panes: readonly PaneAt[]) => {
    set({ panes });
    keep(panes);
  };
  return {
    panes: (begun.length === 0 ? [null, null] : begun).map(paneOf),
    add: (runId) => {
      const { panes } = get();
      if (runId !== null && panes.some((pane) => pane.runId === runId)) return;
      const free = runId === null ? undefined : panes.find((pane) => pane.runId === null);
      if (free !== undefined)
        change(panes.map((pane) => (pane === free ? { ...pane, runId } : pane)));
      else if (panes.length < MOST_PANES) change([...panes, paneOf(runId)]);
      // Without room the last one gives its place.
      else if (runId !== null) change([...panes.slice(0, -1), paneOf(runId)]);
    },
    put: (key, runId) =>
      change(get().panes.map((pane) => (pane.key === key ? { ...pane, runId } : pane))),
    close: (key) => {
      const left = get().panes.filter((pane) => pane.key !== key);
      change(left.length === 0 ? [paneOf(null)] : left);
    },
  };
});
