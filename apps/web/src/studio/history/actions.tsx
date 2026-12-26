/**
 * The four things that a person can do with a run from its history (plan H13, card M7.3 "Inspect, replay, fork and rerun are clearly
 * different"). Each one has its own word, its own sign, its own sentence about what it does NOT do, and its own confirmation. Looking at
 * a turn and replaying the recording change nothing and send nothing; forking and running again make new conversations and runs.
 */
import {
  type Begun,
  type Gap,
  type Look,
  type Pins,
  RUN_MODES,
  type RunMode,
} from "@harness/bff/wire";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { TextArea } from "../../ui/fields.tsx";
import { Icon, type Sign } from "../../ui/icons.tsx";
import { Button } from "../../ui/parts.tsx";
import { oneLine } from "../../ui/text.ts";
import type { RunEvent } from "./turn.ts";
import { useTurnWords } from "./words.ts";

const REPLAY_STEP_MS = 120;

interface Receipt {
  readonly usage: {
    readonly input_uncached_tokens: number;
    readonly input_cached_tokens: number;
    readonly output_tokens: number;
  };
}

export function FourActions({
  runId,
  sessionId,
  sessionTurn,
  goal,
  mode,
  hasEffects,
  events,
}: {
  runId: string;
  sessionId: string;
  sessionTurn: number;
  goal: string;
  mode: string;
  hasEffects: boolean;
  events: readonly RunEvent[];
}) {
  const words = useTurnWords();
  return (
    <section aria-label={words.actionsTitle} className="mt-6 grid gap-4 md:grid-cols-2">
      <Card sign="find" title={words.look.title} about={words.look.about} />
      <Replay events={events} />
      <Fork sessionId={sessionId} sessionTurn={sessionTurn} />
      <Again runId={runId} goal={goal} mode={mode} hasEffects={hasEffects} />
    </section>
  );
}

function Card({
  sign,
  title,
  about,
  children,
}: {
  sign: Sign;
  title: string;
  about: string;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-md border border-control p-4">
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <Icon sign={sign} />
        {title}
      </h3>
      <p className="mt-2 text-secondary">{about}</p>
      {children !== undefined && <div className="mt-3">{children}</div>}
    </div>
  );
}

/** Plays the events that the page already holds, one after the other. It asks nothing of the server. */
function Replay({ events }: { events: readonly RunEvent[] }) {
  const words = useTurnWords();
  const [playing, setPlaying] = useState(false);
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!playing) return;
    if (shown >= events.length) {
      setPlaying(false);
      return;
    }
    const timer = setTimeout(() => setShown((count) => count + 1), REPLAY_STEP_MS);
    return () => clearTimeout(timer);
  }, [playing, shown, events.length]);
  const played = events.slice(0, shown);
  return (
    <Card sign="again" title={words.replay.title} about={words.replay.about}>
      <p role="status" className="mb-2 font-semibold">
        {words.replay.recording}: {words.replay.played(shown, events.length)}
      </p>
      {events.length === 0 ? (
        <p>{words.replay.none}</p>
      ) : (
        <>
          <Button
            onClick={() => {
              if (playing) setPlaying(false);
              else {
                setShown(0);
                setPlaying(true);
              }
            }}
          >
            {playing ? words.replay.stop : words.replay.start}
          </Button>
          <ol aria-label={words.replay.title} className="mt-3 max-h-48 overflow-auto text-sm">
            {played.map((event) => (
              <li key={event.run_seq}>{oneLine(event.event_type, 80)}</li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

/** The fork: what the new conversation does not have is read first, and said above the button. Nothing is made until it is said yes. */
function Fork({ sessionId, sessionTurn }: { sessionId: string; sessionTurn: number }) {
  const words = useTurnWords();
  const id = encodeURIComponent(sessionId);
  const look = useRead<Look>(`/sessions/${id}/fork?turn=${sessionTurn}`);
  const change = useChange<{ turn: number }, Made>({
    method: "POST",
    path: `/sessions/${id}/fork`,
    touches: ["/sessions"],
  });
  const made = change.state.at === "done" ? change.state.answer : null;
  return (
    <Card sign="copy" title={words.fork.title} about={words.fork.about}>
      {look.data === undefined ? (
        <p role="status">{look.error === null ? words.fork.reading : words.fork.noLook}</p>
      ) : (
        <>
          <p className="font-medium">{words.fork.gapsTitle}</p>
          <ul aria-label={words.fork.gapsTitle} className="mt-1 list-disc space-y-1 pl-5">
            {look.data.gaps.map((gap) => (
              <li key={gap.code}>{gapWords(gap, words.fork)}</li>
            ))}
          </ul>
          <p className="mt-3 font-medium">{words.fork.pinsTitle}</p>
          <ul aria-label={words.fork.pinsTitle} className="mt-1 space-y-1 text-sm">
            {pinLines(look.data.pins, words.fork).map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          <div className="mt-3">
            <ConsequenceButton
              change={change}
              body={{ turn: sessionTurn }}
              look="usual"
              title={words.fork.question}
              about={words.fork.dialog}
              yes={words.fork.yes}
            >
              {words.fork.button}
            </ConsequenceButton>
          </div>
          {made !== null && (
            <p role="status" className="mt-2">
              {words.fork.done(made.session_id)}
            </p>
          )}
          {made !== null && <NextTask sessionId={made.session_id} />}
        </>
      )}
    </Card>
  );
}

/** The next task of a fork, in a copy of its own: it begins in the new conversation with the mode worktree, and nothing starts before it is said yes. */
function NextTask({ sessionId }: { sessionId: string }) {
  const words = useTurnWords();
  const headingId = useId();
  const [goal, setGoal] = useState("");
  const change = useChange<{ text: string; mode: "worktree" }, Begun>({
    method: "POST",
    path: `/sessions/${encodeURIComponent(sessionId)}/messages`,
    touches: ["/runs"],
  });
  return (
    <section aria-labelledby={headingId} className="mt-5 space-y-2 border-t border-control pt-4">
      <h4 id={headingId} className="font-semibold">
        {words.fork.nextTitle}
      </h4>
      <p className="text-secondary">{words.fork.nextAbout}</p>
      <TextArea label={words.fork.nextGoal} value={goal} onChange={setGoal} rows={3} />
      {goal.trim() === "" ? (
        <p className="text-sm text-secondary">{words.fork.nextEmpty}</p>
      ) : (
        <ConsequenceButton
          change={change}
          body={{ text: goal, mode: "worktree" }}
          look="usual"
          title={words.fork.nextQuestion}
          about={words.fork.nextDialog}
          yes={words.fork.nextYes}
          done={words.fork.nextDone}
        >
          {words.fork.nextButton}
        </ConsequenceButton>
      )}
    </section>
  );
}

type Made = Look & { readonly session_id: string };
type ForkWords = ReturnType<typeof useTurnWords>["fork"];

function isRunMode(mode: string): mode is RunMode {
  return (RUN_MODES as readonly string[]).includes(mode);
}

function gapWords(gap: Gap, words: ForkWords): string {
  switch (gap.code) {
    case "base_not_kept":
      return words.gap.baseNotKept;
    case "base_moved":
      return words.gap.baseMoved(gap.then.slice(0, 12), gap.now.slice(0, 12));
    case "file_list_not_kept":
      return words.gap.fileListNotKept;
    case "files_moved":
      return words.gap.filesMoved(gap.then, gap.now);
    case "patch_not_kept":
      return words.gap.patchNotKept(gap.files);
    case "contract_not_kept":
      return words.gap.contractNotKept;
    case "tool_versions_not_kept":
      return words.gap.toolVersionsNotKept;
  }
}

/** What the fork keeps, line by line. A thing that was not kept is said so; it is never shown as 0. */
function pinLines(pins: Pins, words: ForkWords): string[] {
  const patch =
    pins.uncommitted_patch.files === null
      ? words.pin.patchUnknown
      : pins.uncommitted_patch.kept
        ? words.pin.noPatch
        : words.pin.patchNotKept(pins.uncommitted_patch.files);
  return [
    pins.base.kept
      ? words.pin.base((pins.base.git_head_sha ?? "").slice(0, 12))
      : words.pin.baseNotKept,
    patch,
    pins.file_list.files === null
      ? words.pin.filesNotKept
      : words.pin.files(pins.file_list.files.length),
    pins.contract.kept ? words.pin.contract : words.pin.contractNotKept,
    words.pin.model(pins.model.model_id),
    words.pin.toolVersions,
  ];
}

function Again({
  runId,
  goal,
  mode,
  hasEffects,
}: {
  runId: string;
  goal: string;
  mode: string;
  hasEffects: boolean;
}) {
  const words = useTurnWords();
  const receipt = useRead<Receipt>(`/runs/${encodeURIComponent(runId)}/receipt`);
  const change = useChange<{ goal: string; mode: RunMode }, { run_id: string }>({
    method: "POST",
    path: "/runs",
    touches: ["/runs"],
  });
  const usage = receipt.data?.usage;
  const tokens =
    usage === undefined
      ? null
      : usage.input_uncached_tokens + usage.input_cached_tokens + usage.output_tokens;
  // A mode that this page cannot start is said, and no button is shown for it.
  if (!isRunMode(mode))
    return (
      <Card sign="again" title={words.again.title} about={words.again.about}>
        <p>{words.again.noMode}</p>
      </Card>
    );
  return (
    <Card sign="again" title={words.again.title} about={words.again.about}>
      <ConsequenceButton
        change={change}
        body={{ goal, mode }}
        look="main"
        title={words.again.question}
        yes={words.again.yes}
        about={
          <div className="space-y-2">
            <p>{words.again.modeLine(mode)}</p>
            <p>{oneLine(goal, 300)}</p>
            <p>{words.again.mayDiffer}</p>
            <p>{words.again.costs}</p>
            <p>
              {tokens === null ? words.again.notMeasured : words.again.firstTokens(String(tokens))}
            </p>
            {hasEffects && <p>{words.again.outside}</p>}
          </div>
        }
        done={words.again.done}
      >
        {words.again.button}
      </ConsequenceButton>
    </Card>
  );
}
