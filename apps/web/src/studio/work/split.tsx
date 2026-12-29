/** Several runs beside each other (plan §14 "Split workspace"). A narrow window shows one of them at a time. */
import type { RunList } from "@harness/bff/wire";
import { Tabs } from "radix-ui";
import { useEffect, useState } from "react";
import { useRead } from "../../api/read.ts";
import { useSigned } from "../../api/session.ts";
import { isRunId, rename, useNamed } from "../../ui/address.ts";
import { useWide } from "../../ui/hooks.ts";
import { useTitle } from "../../ui/page.tsx";
import { Button } from "../../ui/parts.tsx";
import { oneLine, plain } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { Begin } from "./begin.tsx";
import { ENDED, isOwn, type Listed, OWN_RUNS, RunState } from "./listed.tsx";
import { PaneFrame, RunPane } from "./pane.tsx";
import { MOST_PANES, type PaneAt, useWorkspaceSplitStore } from "./split-store.ts";
import { useWorkWords } from "./words.ts";

const LOOK_AGAIN_MS = 3_000;
/** More runs are found with the palette or by their ID. */
const MOST_OFFERED = 8;

export default function Split() {
  const { split } = useWorkWords();
  const isWide = useWide();
  const { panes, add } = useWorkspaceSplitStore();
  const { data } = useRead<RunList>(OWN_RUNS, { every: LOOK_AGAIN_MS });
  /** The pane that somebody has just asked for. */
  const [fresh, setFresh] = useState<number | null>(null);
  const [chosen, setChosen] = useState<number | null>(null);
  useTitle(split.title);
  /** Somebody comes from the page of this run. */
  const asked = useNamed("run");
  useEffect(() => {
    if (asked === null) return;
    if (isRunId(asked)) {
      add(asked);
      const place = useWorkspaceSplitStore.getState().panes.find(({ runId }) => runId === asked);
      setChosen(place?.key ?? null);
    }
    rename("/work/split");
  }, [asked, add]);
  const runs = data?.runs;
  const names = data?.projects ?? {};
  const shown = panes.find(({ key }) => key === chosen) ?? panes[0];

  const more = () => {
    add(null);
    const key = useWorkspaceSplitStore.getState().panes.at(-1)?.key ?? null;
    setFresh(key);
    setChosen(key);
  };
  const paneOf = (pane: PaneAt, isBox: boolean) => (
    <Pane
      key={pane.key}
      pane={pane}
      name={split.pane(panes.indexOf(pane) + 1)}
      runs={runs}
      projects={names}
      isBox={isBox}
      isNew={pane.key === fresh}
    />
  );
  const head = (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight">{split.title}</h1>
        <p className="text-sm text-secondary">{split.about}</p>
      </div>
      {panes.length < MOST_PANES ? (
        <Button isSmall onClick={more}>
          {split.add}
        </Button>
      ) : (
        <p className="text-sm text-muted">{split.full}</p>
      )}
    </header>
  );

  if (isWide)
    return (
      <main
        id="content"
        tabIndex={-1}
        className="flex h-dvh min-w-0 flex-col gap-3 p-4 outline-none"
      >
        {head}
        <div
          className={`grid min-h-0 flex-1 auto-rows-[minmax(26rem,1fr)] gap-3 overflow-y-auto ${panes.length > 1 ? "grid-cols-2" : ""} ${panes.length === 3 ? "[&>:first-child]:row-span-2" : ""}`}
        >
          {panes.map((pane) => paneOf(pane, true))}
        </div>
      </main>
    );
  return (
    <main id="content" tabIndex={-1} className="min-w-0 space-y-3 p-4 outline-none">
      {head}
      <Tabs.Root value={`${shown?.key}`} onValueChange={(key) => setChosen(Number(key))}>
        <Tabs.List aria-label={split.panes} className="flex flex-wrap gap-1">
          {panes.map(({ key, runId }, at) => {
            const run = runs?.find(({ run_id }) => run_id === runId);
            return (
              <Tabs.Trigger
                key={key}
                value={`${key}`}
                className="min-h-11 min-w-0 flex-1 basis-32 rounded-md border border-strong px-3 text-start text-sm text-secondary data-[state=active]:border-amber data-[state=active]:bg-amber-soft data-[state=active]:text-primary"
              >
                <span className="block font-medium">{split.pane(at + 1)}</span>
                <span className="block truncate">
                  {run === undefined ? (runId ?? split.empty) : oneLine(run.goal, 60)}
                </span>
              </Tabs.Trigger>
            );
          })}
        </Tabs.List>
        {shown !== undefined && (
          <Tabs.Content value={`${shown.key}`} className="pt-3">
            {paneOf(shown, false)}
          </Tabs.Content>
        )}
      </Tabs.Root>
    </main>
  );
}

interface PaneOfProps {
  readonly pane: PaneAt;
  /** `Pane 2`. */
  readonly name: string;
  /** Undefined until the server has answered. */
  readonly runs: readonly Listed[] | undefined;
  readonly projects: Readonly<Record<string, string>>;
  readonly isBox: boolean;
  readonly isNew: boolean;
}

function Pane({ pane: { key, runId }, name, runs, projects, isBox, isNew }: PaneOfProps) {
  const { put, close } = useWorkspaceSplitStore();
  const onClose = () => {
    close(key);
    // The button goes away with its pane, and the focus needs another place.
    document.querySelector<HTMLElement>("#content")?.focus();
  };
  const onRun = (next: string) => put(key, next);
  if (runId === null)
    return <Choose {...{ pane: key, name, runs, projects, isBox, isNew, onRun, onClose }} />;
  return (
    <RunPane key={runId} {...{ runId, pane: name, runs: runs ?? [], isBox, onRun, onClose }} />
  );
}

/** A pane where nothing stands yet. */
function Choose({
  pane,
  name,
  runs: all,
  projects,
  isBox,
  isNew,
  onRun,
  onClose,
}: Omit<PaneOfProps, "pane"> & {
  /** Its key. */
  pane: number;
  onRun: (runId: string) => void;
  onClose: () => void;
}) {
  const { split } = useWorkWords();
  const { project } = useSigned();
  const words = useWords();
  const { panes } = useWorkspaceSplitStore();
  const runs = all ?? [];
  const isShown = ({ run_id }: Listed) => panes.some(({ runId }) => runId === run_id);
  const left = runs.filter((run) => isOwn(run) && !isShown(run));
  const isOpen = (run: Listed) => !ENDED.has(run.state);
  const offered = [...left.filter(isOpen), ...left.filter((run) => !isOpen(run))];
  const isBusyHere = runs.some(
    (run) => isOpen(run) && run.project_id === project?.id && run.mode !== "plan",
  );
  return (
    <PaneFrame
      pane={name}
      name={name}
      title={split.choose}
      isBox={isBox}
      isNew={isNew}
      onClose={onClose}
    >
      <div className={`space-y-6 p-4 ${isBox ? "min-h-0 flex-1 overflow-y-auto" : ""}`}>
        {/* No landmarks: each empty pane has the same two parts, and their headings name them. */}
        <div className="space-y-2">
          <h3 className="font-medium">{split.runs}</h3>
          {all === undefined && <p role="status">{words.loading}</p>}
          {all !== undefined && offered.length === 0 && (
            <p className="text-secondary">{split.noRuns}</p>
          )}
          <ul className="space-y-2">
            {offered.slice(0, MOST_OFFERED).map((run) => (
              <li key={run.run_id}>
                <button
                  type="button"
                  onClick={() => onRun(run.run_id)}
                  className="block w-full space-y-0.5 rounded-md border border-strong bg-surface p-3 text-start hover:border-control"
                >
                  <span className="line-clamp-2 font-medium">{oneLine(run.goal, 160)}</span>
                  <span className="flex flex-wrap gap-x-3 text-sm">
                    <RunState run={run} />
                    <span className="text-secondary">
                      {plain(projects[run.project_id] ?? run.project_id)}
                    </span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="space-y-3">
          <h3 className="font-medium">{split.begin}</h3>
          {/* Where another run already writes, a copy of its own keeps the two apart. */}
          {all !== undefined && (
            <Begin
              draft={`pane ${pane}`}
              onBegun={onRun}
              first={isBusyHere ? "worktree" : "ask"}
              rows={3}
            />
          )}
        </div>
      </div>
    </PaneFrame>
  );
}
