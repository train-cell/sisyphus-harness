/** The parts of one run on the page. The page of a run and a pane beside others show the same ones, each in its own order. */
import type { RunView } from "@harness/bff/wire";
import { Tabs } from "radix-ui";
import { type ReactNode, type RefObject, useCallback, useMemo } from "react";
import { flushSync } from "react-dom";
import { isSignedOut } from "../api/client.ts";
import { useSigned } from "../api/session.ts";
import { PendingForRun } from "../preview/pending.tsx";
import type { Panel } from "../ui/layout.ts";
import { Notice, Wrong } from "../ui/parts.tsx";
import { firstLines, plain } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { Activity } from "./activity.tsx";
import { Agents } from "./agents.tsx";
import { Changes } from "./changes.tsx";
import { Checks } from "./checks.tsx";
import { type Followed, useDiff } from "./data.ts";
import { useDeciding } from "./decide.ts";
import { Details } from "./details.tsx";
import { Made } from "./made.tsx";
import { endOf, yoursOf } from "./proof.ts";
import { Questions } from "./question.tsx";
import { goneRunOf } from "./states.ts";
import { Steps } from "./steps.tsx";
import { useTold } from "./told.ts";
import { Trouble } from "./trouble.tsx";
import { Unread } from "./unread.tsx";

interface Given {
  readonly view: RunView;
  readonly followed: Followed;
  readonly refetch: () => Promise<unknown>;
  /** The questions stand above the activity, so while there is one the page does not move away from it. */
  readonly areQuestionsAbove: boolean;
  readonly onPanel: (panel: Panel) => void;
  /** A new run of the same session has begun. */
  readonly onBegun: (runId: string) => void;
  /** Where the tabs of this run are. */
  readonly tabs: RefObject<HTMLElement | null>;
}

export function useRunParts(given: Given) {
  const { view, followed, refetch, areQuestionsAbove, onPanel, onBegun, tabs } = given;
  const words = useWords();
  const { run, approvals } = view;
  const { timeline } = followed;
  const diff = useDiff(run, followed.files);
  const look = useCallback(() => refetch(), [refetch]);
  const deciding = useDeciding(approvals, look);
  const open = deciding.cards.filter(({ step }) => step.at !== "settled");
  const end = run.receipt === undefined ? null : endOf(run, words).text;
  const yours = useMemo(() => yoursOf(run), [run]);
  const checks = timeline.checks.filter(({ name }) => !yours.has(name));
  const told = useTold(followed.line, checks.at(-1), end, deciding.cards);
  const title = useMemo(() => firstLines(plain(run.contract.goal).trim(), 1).shown, [run]);
  return {
    title,
    told,
    look,
    waiting: open.length,
    activity: (
      <Activity
        run={run}
        followed={followed}
        isHeld={areQuestionsAbove && open.length > 0}
        isAsked={(approval) => open.some(({ question }) => question.approval_id === approval)}
      />
    ),
    /** How far the work is and who helps with it, and what a person has written and nobody has read: words that came too late, and comments on any line of the run. It stands beside every tab. */
    pending: (
      <>
        <Steps steps={timeline.steps} />
        <Agents run={run} />
        <Unread run={run} onBegun={onBegun} />
        <PendingForRun
          sessionId={run.session_id}
          isAtWork={run.receipt === undefined}
          isGone={goneRunOf(view) !== null}
        />
      </>
    ),
    questions: (
      <>
        <Trouble {...approvals} />
        <Questions
          run={run}
          deciding={deciding}
          checks={checks}
          files={diff.data?.files.length ?? null}
          now={approvals.now}
          always={approvals.always}
          onSeeChanges={() => {
            // Drawn at once, because only the tab that is chosen takes the focus.
            flushSync(() => onPanel("changes"));
            tabs.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
          }}
        />
      </>
    ),
    panels: [
      {
        name: "changes",
        label: (
          <>
            {words.changes.title}
            {diff.data !== undefined && <Count of={diff.data.files.length} />}
          </>
        ),
        content: (
          <div className="space-y-6">
            <Made runId={run.run_id} files={followed.files} />
            <Changes diff={diff} run={run} />
          </div>
        ),
      },
      {
        name: "checks",
        label: words.checks.title,
        content: <Checks run={run} isLost={view.is_lost} timeline={timeline} />,
      },
      {
        name: "details",
        label: words.details.title,
        content: <Details view={view} spent={timeline.spent} />,
      },
    ] satisfies readonly RunPanel[],
  };
}

interface RunPanel {
  readonly name: Panel;
  readonly label: ReactNode;
  readonly content: ReactNode;
}

export function RunTabs({
  place,
  panels,
  chosen,
  onPanel,
}: {
  place: RefObject<HTMLDivElement | null>;
  panels: readonly RunPanel[];
  chosen: Panel;
  onPanel: (panel: Panel) => void;
}) {
  const words = useWords();
  return (
    <Tabs.Root ref={place} value={chosen} onValueChange={(next) => onPanel(next as Panel)}>
      <h2 className="sr-only">{words.question.evidence}</h2>
      <Tabs.List
        aria-label={words.question.evidence}
        className="flex flex-wrap gap-x-1 border-b border-strong"
      >
        {panels.map(({ name, label }) => (
          <Tabs.Trigger
            key={name}
            value={name}
            className="-mb-px min-h-11 min-w-0 border-b-2 border-transparent px-2 sm:px-3 font-medium text-secondary hover:text-primary data-[state=active]:border-amber data-[state=active]:text-primary"
          >
            {label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>
      {panels.map(({ name, content }) => (
        <Tabs.Content key={name} value={name} className="pt-4">
          {content}
        </Tabs.Content>
      ))}
    </Tabs.Root>
  );
}

function Count({ of }: { of: number }) {
  return (
    <span className="ms-1.5 rounded-full bg-elevated px-2 py-0.5 text-sm text-secondary">{of}</span>
  );
}

/** What stands on the page may be old, and then the page says so. */
export function Connection({ followed: { line, error, readAgain } }: { followed: Followed }) {
  const words = useWords();
  const { command } = useSigned();
  if (line === "failed" && !isSignedOut(error))
    return (
      <div className="p-4 pb-0">
        <Wrong error={error} title={words.lines.failed} onAgain={readAgain} />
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
