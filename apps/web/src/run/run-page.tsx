/** One run: what it does, what it waits for, and what proves the result (plan H13 "Work" and "Review", for a single run). */
import type { RunView } from "@harness/bff/wire";
import { useEffect, useRef } from "react";
import { isSignedOut, Unreachable } from "../api/client.ts";
import { useSigned } from "../api/session.ts";
import { CommentsOn } from "../preview/lines.tsx";
import { go, runPath } from "../ui/address.ts";
import { useWide } from "../ui/hooks.ts";
import { useLayout } from "../ui/layout.ts";
import { NAME } from "../ui/name.ts";
import { Wrong } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";
import { type Followed, useFollowed, useRunView } from "./data.ts";
import { Connection, RunTabs, useRunParts } from "./run-parts.tsx";
import { Say } from "./say.tsx";
import { goneRunOf } from "./states.ts";
import { Strip } from "./strip.tsx";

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
  const { run } = view;
  const tabs = useRef<HTMLDivElement>(null);
  const { title, told, look, waiting, activity, questions, pending, panels } = useRunParts({
    ...{ view, followed, refetch, tabs, areQuestionsAbove: !isWide },
    ...{ onPanel: (next) => set({ panel: next }), onBegun: (next) => go(runPath(next)) },
  });

  useEffect(() => {
    const state = waiting > 0 ? words.tab.asks : run.receipt === undefined ? null : words.tab.ended;
    document.title = [state, title.slice(0, 60), NAME].filter((part) => part !== null).join(" · ");
  }, [waiting, run.receipt, title, words]);

  const whole = (
    <>
      {activity}
      <Say
        sessionId={run.session_id}
        isAtWork={run.receipt === undefined}
        goneRun={goneRunOf(view)}
        onBegun={(next) => go(runPath(next))}
      />
    </>
  );
  const evidence = (
    <RunTabs
      place={tabs}
      panels={
        isWide
          ? panels
          : [{ name: "activity", label: words.activity.title, content: whole }, ...panels]
      }
      chosen={isWide && panel === "activity" ? "changes" : panel}
      onPanel={(next) => set({ panel: next })}
    />
  );
  return (
    <CommentsOn value={run.session_id}>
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
              {whole}
            </section>
            <div className="top-(--strip) max-h-[calc(100dvh-var(--strip))] min-w-0 space-y-6 overflow-y-auto border-s border-subtle px-6 py-5 [@media(min-height:36rem)]:sticky">
              {questions}
              {pending}
              {evidence}
            </div>
          </div>
        ) : (
          <div className="space-y-5 px-4 pt-4">
            {questions}
            {pending}
            {evidence}
          </div>
        )}
      </main>
    </CommentsOn>
  );
}
