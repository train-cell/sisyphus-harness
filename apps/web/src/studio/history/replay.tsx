/**
 * Plays the recording of a run again (plan H13 "replay recorded events"): what the agent said, what it called and what was checked, in
 * their order, drawn by the same reducer and the same lines as the live page. It asks nothing of the kernel and changes nothing. The time
 * between the events is not the one of the run: the longest recording is over in a quarter of a minute.
 */
import type { StreamMessage } from "@harness/bff/wire";
import { useEffect, useReducer, useRef } from "react";
import { ActivityLine } from "../../run/activity.tsx";
import { NOTHING, reduce, type Timeline } from "../../run/timeline.ts";
import { useFormat } from "../../ui/format.ts";
import { Button } from "../../ui/parts.tsx";
import { useActionWords } from "./action-words.ts";
import { Card } from "./actions.tsx";
import type { RunEvent } from "./turn.ts";

const STEP_MS = 100;
const MOST_STEPS = 150;
/** More entries than so many are never drawn here. */
const DRAWN = 40;

interface Playing {
  readonly shown: number;
  readonly timeline: Timeline;
  readonly state: "still" | "plays" | "ended";
}
const STILL: Playing = { shown: 0, timeline: NOTHING, state: "still" };

/** The events that come next, or what the person has pressed. */
type Act = "start" | "stop" | readonly RunEvent[];

const messageOf = (event: RunEvent): StreamMessage => ({ type: "event", event }) as StreamMessage;

function playing(before: Playing, act: Act): Playing {
  if (act === "start") return { ...STILL, state: "plays" };
  if (act === "stop") return { ...before, state: "still" };
  if (act.length === 0) return { ...before, state: "ended" };
  return {
    shown: before.shown + act.length,
    timeline: reduce(before.timeline, act.map(messageOf)),
    state: "plays",
  };
}

const nobody = () => undefined;

export function Replay({ runId, events }: { runId: string; events: readonly RunEvent[] }) {
  const { replay: words } = useActionWords();
  const format = useFormat();
  const [{ shown, timeline, state }, act] = useReducer(playing, STILL);
  const box = useRef<HTMLDivElement>(null);
  const isPlaying = state === "plays";
  const size = Math.max(1, Math.ceil(events.length / MOST_STEPS));

  useEffect(() => {
    if (!isPlaying) return;
    const next = events.slice(shown, shown + size);
    const timer = setTimeout(() => act(next), next.length === 0 ? 0 : STEP_MS);
    return () => clearTimeout(timer);
  }, [isPlaying, shown, size, events]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the end of the box moves with everything that is shown
  useEffect(() => {
    if (isPlaying) box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [isPlaying, shown]);

  const items = timeline.items.slice(-DRAWN);
  return (
    <Card sign="clock" title={words.title} about={words.about}>
      {events.length === 0 ? (
        <p>{words.none}</p>
      ) : (
        <>
          <Button onClick={() => act(isPlaying ? "stop" : "start")}>
            {isPlaying ? words.stop : words.start}
          </Button>
          <p className="mt-3 font-semibold tabular-nums">
            {words.played(format.number(shown), format.number(events.length))}
          </p>
          {/* Only the beginning and the end are said aloud, and not each step. */}
          <p role="status" className="text-sm text-secondary">
            {state === "plays" ? words.plays : state === "ended" ? words.ended : ""}
          </p>
          {timeline.items.length > DRAWN && (
            <p className="mt-2 text-sm text-secondary">{words.last(DRAWN)}</p>
          )}
          {items.length > 0 && (
            <section
              ref={box}
              aria-label={words.list}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must take the focus, so that the keys can scroll it
              tabIndex={0}
              className="mt-3 max-h-80 overflow-y-auto rounded-md border border-subtle p-3"
            >
              <ol className="space-y-3">
                {items.map((item) => (
                  <ActivityLine
                    key={item.id}
                    item={item}
                    runId={runId}
                    isHere={false}
                    onAgain={nobody}
                  />
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </Card>
  );
}
