/** One run: what it does, what it waits for, and what proves the result (plan H13 "Work" and "Review", for a single run). */
import type { RunView } from "@harness/bff/wire";
import { Tabs } from "radix-ui";
import { type ReactNode, useCallback, useEffect, useMemo } from "react";
import { flushSync } from "react-dom";
import { Activity } from "./activity.tsx";
import { isSignedOut, Unreachable } from "./api.ts";
import { Changes } from "./changes.tsx";
import { Checks } from "./checks.tsx";
import { type Followed, useDiff, useFollowed, useRunView, useSigned, useWide } from "./data.ts";
import { useDeciding } from "./decide.ts";
import { Details } from "./details.tsx";
import { type Panel, useLayout } from "./layout.ts";
import { NAME } from "./name.ts";
import { Notice, Wrong } from "./parts.tsx";
import { Questions } from "./question.tsx";
import { Trouble } from "./start.tsx";
import { Strip } from "./strip.tsx";
import { firstLines, plain } from "./text.ts";
import { useTold } from "./told.ts";
import { useWords } from "./words/index.ts";

export function RunPage({ runId }: { runId: string }) {
  const words = useWords();
  const { command } = useSigned();
  const followed = useFollowed(runId);
  const found = useRunView(runId, followed.record);
  if (found.data === undefined)
    return (
      <main id="content" tabIndex={-1} className="mx-auto max-w-2xl p-4 sm:p-8">
        <h1 className="sr-only">
          {words.details.run} {runId}
        </h1>
        {found.error === null || isSignedOut(found.error) ? (
          <p role="status">{words.loading}</p>
        ) : (
          <div className="space-y-3">
            <Wrong error={found.error} onAgain={() => void found.refetch()} />
            {found.error instanceof Unreachable && <p>{words.serverGone(command)}</p>}
          </div>
        )}
      </main>
    );
  return <Shown view={found.data} followed={followed} refetch={found.refetch} />;
}

interface ShownProps {
  readonly view: RunView;
  readonly followed: Followed;
  readonly refetch: () => Promise<unknown>;
}

function Shown({ view, followed, refetch }: ShownProps) {
  const words = useWords();
  const isWide = useWide();
  const { panel, set } = useLayout();
  const { run, approvals } = view;
  const { timeline } = followed;
  const diff = useDiff(run, followed.files);
  const look = useCallback(() => refetch(), [refetch]);
  const deciding = useDeciding(approvals, look);
  const open = deciding.cards.filter(({ step }) => step.at !== "settled");
  const waiting = open.length;
  const told = useTold(followed, run.receipt?.terminal_state ?? null, deciding.cards);
  const title = useMemo(() => firstLines(plain(run.contract.goal).trim(), 1).shown, [run]);

  useEffect(() => {
    const state = waiting > 0 ? words.tab.asks : run.receipt === undefined ? null : words.tab.ended;
    document.title = [state, title.slice(0, 60), NAME].filter((part) => part !== null).join(" · ");
  }, [waiting, run.receipt, title, words]);

  const activity = (
    <Activity
      run={run}
      followed={followed}
      isHeld={!isWide && waiting > 0}
      isAsked={(approval) => open.some(({ question }) => question.approval_id === approval)}
    />
  );
  const questions = (
    <>
      <Trouble {...approvals} />
      <Questions
        run={run}
        deciding={deciding}
        checks={timeline.checks}
        files={diff.data?.files.length ?? null}
        now={approvals.now}
        onSeeChanges={() => {
          // Drawn at once, because only the tab that is chosen takes the focus.
          flushSync(() => set({ panel: "changes" }));
          document.querySelector<HTMLElement>("#evidence [aria-selected=true]")?.focus();
        }}
      />
    </>
  );
  const panels: readonly (readonly [Panel, ReactNode, ReactNode])[] = [
    ...(isWide ? [] : [["activity", words.activity.title, activity] as const]),
    [
      "changes",
      <>
        {words.changes.title}
        {diff.data !== undefined && <Count of={diff.data.files.length} />}
      </>,
      <Changes key="changes" diff={diff} />,
    ],
    ["checks", words.checks.title, <Checks key="checks" run={run} timeline={timeline} />],
    ["details", words.details.title, <Details key="details" view={view} spent={timeline.spent} />],
  ];
  const chosen = isWide && panel === "activity" ? "changes" : panel;
  const evidence = (
    <Tabs.Root value={chosen} onValueChange={(next) => set({ panel: next as Panel })}>
      <h2 className="sr-only">{words.question.evidence}</h2>
      <Tabs.List
        id="evidence"
        aria-label={words.question.evidence}
        className="flex flex-wrap gap-x-1 border-b border-strong"
      >
        {panels.map(([name, label]) => (
          <Tabs.Trigger
            key={name}
            value={name}
            className="-mb-px min-h-11 border-b-2 border-transparent px-2 sm:px-3 font-medium text-secondary hover:text-primary data-[state=active]:border-amber data-[state=active]:text-primary"
          >
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {panels.map(([name, , content]) => (
        <Tabs.Content key={name} value={name} className="pt-4">
          {content}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );

  return (
    <main id="content" tabIndex={-1}>
      <p role="status" className="sr-only">
        {told}
      </p>
      <Strip view={view} title={title} followed={followed} waiting={waiting} onStopped={look} />
      <Connection followed={followed} />
      {isWide ? (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(26rem,2fr)] xl:grid-cols-[minmax(0,1fr)_minmax(30rem,1fr)]">
          <section aria-labelledby="activity" className="min-w-0 px-6 pt-5">
            <h2 id="activity" className="mb-3 text-lg font-semibold">
              {words.activity.title}
            </h2>
            {activity}
          </section>
          <div className="top-(--strip) max-h-[calc(100dvh-var(--strip))] min-w-0 space-y-6 overflow-y-auto border-s border-subtle px-6 py-5 [@media(min-height:36rem)]:sticky">
            {questions}
            {evidence}
          </div>
        </div>
      ) : (
        <div className="space-y-5 px-4 pt-4">
          {questions}
          {evidence}
        </div>
      )}
    </main>
  );
}

function Count({ of }: { of: number }) {
  return (
    <span className="ms-1.5 rounded-full bg-elevated px-2 py-0.5 text-sm text-secondary">{of}</span>
  );
}

/** What stands on the page may be old, and then the page says so. */
function Connection({ followed: { line, error } }: { followed: Followed }) {
  const words = useWords();
  const { command } = useSigned();
  if (line === "failed" && !isSignedOut(error))
    return (
      <div className="p-4 pb-0">
        <Wrong error={error} title={words.lines.failed} onAgain={() => location.reload()} />
      </div>
    );
  if (line !== "reconnecting" && line !== "full" && line !== "kernel_lost") return null;
  return (
    <div className="p-4 pb-0">
      <Notice role="status" tone="warn" sign="warn" title={words.lines[line]}>
        {line === "reconnecting" ? <p>{words.serverGone(command)}</p> : undefined}
      </Notice>
    </div>
  );
}
