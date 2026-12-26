/**
 * The four things that a person can do with a run from its history (plan H13, card M7.3 "Inspect, replay, fork and rerun are clearly
 * different"). Each one has its own word, its own sign, its own sentence about what it does NOT do, and its own confirmation. Looking at
 * a turn and replaying the recording change nothing and send nothing; forking and running again make new conversations and runs.
 */
import type { RunMode } from "@harness/bff/wire";
import { type ReactNode, useEffect, useState } from "react";
import { useChange } from "../../api/change.ts";
import { useRead } from "../../api/read.ts";
import { ConsequenceButton } from "../../ui/consequence.tsx";
import { Icon, type Sign } from "../../ui/icons.tsx";
import { Button, CommandLine } from "../../ui/parts.tsx";
import { oneLine } from "../../ui/text.ts";
import type { RunEvent } from "./turn.ts";
import { useTurnWords } from "./words.ts";

/** The command of the terminal, put in by the build from the one place where the product's name stands. */
declare const __COMMAND__: string;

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
  turn,
  goal,
  mode,
  hasEffects,
  events,
}: {
  runId: string;
  turn: number;
  goal: string;
  mode: RunMode;
  hasEffects: boolean;
  events: readonly RunEvent[];
}) {
  const words = useTurnWords();
  return (
    <section aria-label={words.actionsTitle} className="mt-6 grid gap-4 md:grid-cols-2">
      <Card sign="find" title={words.look.title} about={words.look.about} />
      <Replay events={events} />
      <Fork runId={runId} turn={turn} />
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
            {played.map((event, index) => (
              <li key={`${index}-${event.event_type}`}>{oneLine(event.event_type, 80)}</li>
            ))}
          </ol>
        </>
      )}
    </Card>
  );
}

/** Says where the fork is made, and why its button is not here yet. */
function Fork({ runId, turn }: { runId: string; turn: number }) {
  const words = useTurnWords();
  return (
    <Card sign="copy" title={words.fork.title} about={words.fork.about}>
      <p>{words.fork.notYet}</p>
      <p className="mt-2 text-sm text-secondary">{words.fork.command}</p>
      <CommandLine>{`${__COMMAND__} fork ${runId} --turn ${turn}`}</CommandLine>
    </Card>
  );
}

function Again({
  runId,
  goal,
  mode,
  hasEffects,
}: {
  runId: string;
  goal: string;
  mode: RunMode;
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
