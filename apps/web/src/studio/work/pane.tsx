/**
 * One run in a pane beside others (plan §14 "Split workspace"): its project, branch, model, how full its context is, and who writes in its
 * folder. Below that are the same activity, questions and proofs as on its own page.
 */
import type { Run, RunView } from "@harness/bff/wire";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { isSignedOut } from "../../api/client.ts";
import { CommentsOn } from "../../preview/lines.tsx";
import { Scroller } from "../../run/activity.tsx";
import { type Followed, useFollowed, useRunView } from "../../run/data.ts";
import { Connection, RunTabs, useRunParts } from "../../run/run-parts.tsx";
import { Say } from "../../run/say.tsx";
import { goneRunOf } from "../../run/states.ts";
import { Now, Part, Stop } from "../../run/strip.tsx";
import type { Model } from "../../run/timeline.ts";
import { linkTo, runPath } from "../../ui/address.ts";
import { useFormat } from "../../ui/format.ts";
import type { Panel } from "../../ui/layout.ts";
import { Button, State, Wrong } from "../../ui/parts.tsx";
import { oneLine } from "../../ui/text.ts";
import { useWords } from "../../words/index.ts";
import { ENDED, type Listed } from "./listed.tsx";
import { useWorkWords } from "./words.ts";

interface PaneProps {
  readonly runId: string;
  /** `Pane 2`. */
  readonly pane: string;
  /** All runs that the page knows, for the question who else writes in the same folder. */
  readonly runs: readonly Listed[];
  /** It scrolls inside of itself. A narrow window has one pane at a time, and then the whole page scrolls. */
  readonly isBox: boolean;
  readonly onRun: (runId: string) => void;
  readonly onClose: () => void;
}

export function RunPane(props: PaneProps) {
  const { runId, pane, isBox, onClose } = props;
  const words = useWords();
  const followed = useFollowed(runId);
  const found = useRunView(runId, followed.record);
  if (found.data !== undefined)
    return <Shown {...props} view={found.data} followed={followed} refetch={found.refetch} />;
  return (
    <PaneFrame pane={pane} name={runId} title={runId} isBox={isBox} onClose={onClose}>
      <div className="p-4">
        {found.error === null || isSignedOut(found.error) ? (
          <p role="status">{words.loading}</p>
        ) : (
          <Wrong error={found.error} onAgain={() => void found.refetch()} />
        )}
      </div>
    </PaneFrame>
  );
}

interface ShownProps extends PaneProps {
  readonly view: RunView;
  readonly followed: Followed;
  readonly refetch: () => Promise<unknown>;
}

function Shown({ view, followed, refetch, pane, runs, isBox, onRun, onClose }: ShownProps) {
  const words = useWords();
  const { split } = useWorkWords();
  const { run, branch } = view;
  const { contract } = run;
  const isOver = run.receipt !== undefined;
  const [panel, setPanel] = useState<Panel>("activity");
  const [box, setBox] = useState<HTMLElement | null>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { title, told, look, waiting, activity, questions, pending, panels } = useRunParts({
    ...{ view, followed, refetch, tabs },
    areQuestionsAbove: true,
    ...{ onPanel: setPanel, onBegun: onRun },
  });
  return (
    <CommentsOn value={run.session_id}>
      <PaneFrame
        pane={pane}
        name={title}
        title={
          <a {...linkTo(runPath(run.run_id))} className="underline-offset-4 hover:underline">
            {oneLine(title, 160)}
          </a>
        }
        heading={heading}
        isBox={isBox}
        onClose={onClose}
        facts={
          <>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <p className="min-w-0 flex-1 basis-32 font-medium">
                <Now view={view} doing={followed.timeline.doing} waiting={waiting} />
              </p>
              {!isOver && (
                <Stop run={run} onStopped={look} onOver={() => heading.current?.focus()} />
              )}
            </div>
            <dl className="flex flex-wrap gap-x-5 gap-y-0.5 text-sm">
              <Part name={words.strip.project}>{oneLine(contract.project.display_name, 60)}</Part>
              <Part name={words.strip.branch}>
                {branch === null ? words.start.noBranch : oneLine(branch, 60)}
              </Part>
              <Part name={words.strip.mode}>{words.modes[contract.mode][0]}</Part>
              <Part name={split.model}>
                <ModelName model={followed.timeline.model} />
              </Part>
              <Part name={split.context}>
                <Context model={followed.timeline.model} />
              </Part>
              <Part name={split.writer}>
                <Writer run={run} runs={runs} />
              </Part>
            </dl>
          </>
        }
        foot={
          <Say
            isShort
            sessionId={run.session_id}
            isAtWork={!isOver}
            goneRun={goneRunOf(view)}
            onBegun={onRun}
          />
        }
      >
        <p role="status" className="sr-only">
          {told !== "" && `${oneLine(title, 60)}: ${told}`}
        </p>
        <Connection followed={followed} />
        {/* The list looks at what scrolls, so it is drawn when that is there. */}
        <div
          ref={setBox}
          className={isBox ? "min-h-0 flex-1 overflow-y-auto px-4 pt-3" : "px-4 pt-3"}
        >
          {box !== null && (
            <Scroller value={isBox ? box : null}>
              <div className="space-y-4">
                {questions}
                {pending}
                <RunTabs
                  place={tabs}
                  panels={[
                    { name: "activity", label: words.activity.title, content: activity },
                    ...panels,
                  ]}
                  chosen={panel}
                  onPanel={setPanel}
                />
              </div>
            </Scroller>
          )}
        </div>
      </PaneFrame>
    </CommentsOn>
  );
}

/** The border of a pane, its heading and the way to close it. */
export function PaneFrame({
  pane,
  name,
  title,
  heading,
  isBox,
  isNew = false,
  onClose,
  facts,
  foot,
  children,
}: {
  /** `Pane 2`. Two panes can say the same, and whoever hears the page has to know which one it is. */
  pane: string;
  /** What the pane is called where there is only text. */
  name: string;
  title: ReactNode;
  heading?: React.RefObject<HTMLHeadingElement | null>;
  isBox: boolean;
  /** Somebody has just asked for it, so they go on here. */
  isNew?: boolean;
  onClose: () => void;
  facts?: ReactNode;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const { split } = useWorkWords();
  const id = useId();
  const own = useRef<HTMLHeadingElement>(null);
  const place = heading ?? own;
  useEffect(() => {
    if (isNew) place.current?.focus();
  }, [isNew, place]);
  return (
    <section
      aria-labelledby={`${id} ${id}-pane`}
      className={`flex min-w-0 flex-col rounded-md border border-strong bg-canvas ${isBox ? "min-h-0 overflow-hidden" : ""}`}
    >
      <span id={`${id}-pane`} hidden>
        {pane}
      </span>
      <div className="space-y-2 border-b border-subtle bg-surface px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <h2 ref={place} id={id} tabIndex={-1} className="line-clamp-2 min-w-0 font-semibold">
            {title}
          </h2>
          <Button
            look="quiet"
            sign="cross"
            isSmall
            aria-label={split.close(oneLine(name, 60))}
            onClick={onClose}
          />
        </div>
        {facts}
      </div>
      {children}
      {foot !== undefined && <div className="px-4">{foot}</div>}
    </section>
  );
}

function ModelName({ model: { name, isLocal } }: { model: Model }) {
  const { split } = useWorkWords();
  if (name === null) return split.notKnown;
  return (
    <>
      {oneLine(name, 80)}
      {isLocal && <span className="text-secondary"> ({split.isLocal})</span>}
    </>
  );
}

/** How much of what the model reads at once was full at its last request. */
function Context({ model: { window, used, isCounted } }: { model: Model }) {
  const { split } = useWorkWords();
  const format = useFormat();
  if (used === null) return split.notKnown;
  const said = (text: string) => (isCounted ? text : split.most(text));
  if (window === null || window <= 0) return said(split.used(format.short(used)));
  const share = Math.min(1, used / window);
  const text = said(split.full_by(format.percent(share), format.short(window)));
  const isNearFull = share >= 0.85;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <meter
        className="sr-only"
        aria-label={split.context}
        min={0}
        max={100}
        value={Math.round(100 * share)}
      >
        {text}
      </meter>
      <span
        aria-hidden="true"
        className="inline-block h-2 w-16 overflow-hidden rounded-full border border-control bg-canvas"
      >
        <span
          className={`block h-full ${isNearFull ? "bg-warn" : "bg-amber"}`}
          style={{ width: `${100 * share}%` }}
        />
      </span>
      <span>{text}</span>
    </span>
  );
}

const WRITES: ReadonlySet<string> = new Set(["ask", "accept_edits"]);

/** Who may change files in the folder of this run now. Two runs that write in one folder get in the way of each other. */
function Writer({ run, runs }: { run: Run; runs: readonly Listed[] }) {
  const { split } = useWorkWords();
  const { mode } = run.contract;
  if (run.receipt !== undefined) return split.nobodyEnded;
  if (mode === "plan") return split.nobodyReads;
  if (mode === "worktree") return split.ownCopy;
  const others = runs.filter(
    (other) =>
      other.project_id === run.project_id &&
      other.run_id !== run.run_id &&
      other.parent_run_id !== run.run_id &&
      other.run_id !== run.parent_run_id &&
      WRITES.has(other.mode) &&
      !ENDED.has(other.state),
  ).length;
  if (others === 0) return split.thisRun;
  return (
    <State sign="warn" tone="warn">
      {split.withOthers(others)}
    </State>
  );
}
