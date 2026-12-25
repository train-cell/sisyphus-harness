/**
 * The answers to a question (plan H13). What stands under a pointer or a finger can change in the moment of a press, so a question
 * takes a yes only when it could be read before. A press that came too early counts for nothing, and the page says so.
 */
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "../ui/parts.tsx";
import { useWords } from "../words/index.ts";

/** So long everything that can be allowed stands still on the screen before a press counts. */
const QUIET_MS = 1_000;

export interface Quiet {
  readonly isOn: boolean;
  /** Whether something at this time of the clock of the page was too early. */
  readonly isEarly: (at: number) => boolean;
  /** The question at which a press was too early. */
  readonly early: string | null;
  readonly wasEarly: (id: string) => void;
}

/**
 * `shown`: all that a yes on the page could mean now. With another one everything waits again, because questions move into each other's
 * place, and a hand that goes on pressing makes it wait again too, so it never gets through.
 */
export function useQuiet(shown: string): Quiet {
  const [now, setNow] = useState<Now>({ shown, wait: 0, early: null });
  // While drawing, so there is no moment in which a new question is there and its wait has not begun.
  if (now.shown !== shown) setNow({ shown, wait: now.wait + 1, early: null });
  const [over, setOver] = useState(-1);
  const readyAt = useRef(Number.POSITIVE_INFINITY);
  const { wait, early } = now;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    readyAt.current = Number.POSITIVE_INFINITY;
    // From the first picture with it. A window that nobody sees draws none, so there the wait begins when somebody comes back.
    const frame = requestAnimationFrame(() => {
      readyAt.current = performance.now() + QUIET_MS;
      timer = setTimeout(() => setOver(wait), QUIET_MS);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [wait]);
  const isOn = over !== wait;
  return {
    isOn,
    // A busy page hears of a press late. What counts is when the hand made it.
    isEarly: (at) => isOn || at < readyAt.current,
    early,
    wasEarly: (id) => setNow((before) => ({ ...before, wait: before.wait + 1, early: id })),
  };
}

interface Now {
  readonly shown: string;
  /** Which wait it is. Each one is new, also when the same question comes back after an answer that was not taken. */
  readonly wait: number;
  readonly early: string | null;
}

interface AnswersProps {
  /** Of the question. */
  readonly id: string;
  /** The element that says what the yes allows. */
  readonly labelledBy: string;
  readonly quiet: Quiet;
  readonly isBusy: boolean;
  readonly yes: string;
  readonly onYes: () => void;
  /** The no. It does no harm, so it never waits. */
  readonly children: ReactNode;
}

/** Both answers, and under them why the yes waits. */
export function Answers({ id, labelledBy, quiet, isBusy, yes, onYes, children }: AnswersProps) {
  const words = useWords();
  const why = useId();
  /** The press that may become a click began too early, or is a key that nobody has let go. */
  const isBad = useRef(false);
  const isWaiting = quiet.isOn && !isBusy;
  const isTold = quiet.early === id;
  return (
    <>
      <div className="flex flex-wrap gap-3">
        <Button
          look="main"
          sign={isWaiting ? "clock" : "check"}
          isBusy={isBusy || quiet.isOn}
          aria-describedby={isWaiting ? `${labelledBy} ${why}` : labelledBy}
          onPointerDown={({ timeStamp }) => {
            isBad.current = quiet.isEarly(timeStamp);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            if (event.repeat) event.preventDefault();
            isBad.current = event.repeat || quiet.isEarly(event.timeStamp);
          }}
          onClickCapture={(event) => {
            const isCounted = !isBad.current && !quiet.isEarly(event.timeStamp);
            isBad.current = false;
            if (isCounted || isBusy) return;
            event.stopPropagation();
            quiet.wasEarly(id);
          }}
          onClick={onYes}
        >
          {yes}
        </Button>
        {children}
      </div>
      {/* It keeps its place when there is nothing to say, so that no other button moves under a pointer. */}
      <p
        id={why}
        role="status"
        className={`text-sm text-secondary ${isWaiting || isTold ? "" : "invisible"}`}
      >
        {isTold ? words.question.tooEarly : words.question.soon}
      </p>
    </>
  );
}
