/** The bar of a run: which project and branch, what it may do, what it does now, what is left of its limits, and the way to stop it. */
import type { CancelBody, Run, RunView } from "@harness/bff/wire";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ApiFailed, change, isUncertain, newCommand } from "../api/client.ts";
import { linkTo, pathTo } from "../ui/address.ts";
import { type Format, useFormat } from "../ui/format.ts";
import { useNow } from "../ui/hooks.ts";
import { Button, State, Wrong } from "../ui/parts.tsx";
import { oneLine } from "../ui/text.ts";
import { useWords, type Words } from "../words/index.ts";
import { Conversation } from "./conversation.tsx";
import type { Followed } from "./data.ts";
import { endOf, endOfState } from "./proof.ts";
import { questionsOf } from "./question.tsx";
import { nowOf, reasonOf } from "./states.ts";
import type { Doing, Timeline } from "./timeline.ts";

/** The part of the window that the bar may take. */
const MOST_OF_WINDOW = 0.35;

const WAY = "py-1 text-sm underline underline-offset-4 hover:text-amber";

interface StripProps {
  readonly view: RunView;
  readonly title: string;
  readonly followed: Followed;
  readonly waiting: number;
  readonly onStopped: () => Promise<unknown>;
}

export function Strip({ view, title, followed, waiting, onStopped }: StripProps) {
  const { run, branch } = view;
  const words = useWords();
  const format = useFormat();
  const place = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const { contract, receipt } = run;
  const isOver = receipt !== undefined;
  const now = useNow(!isOver);
  const [mode, modeAbout] = words.modes[contract.mode];
  const { timeline } = followed;

  // How high the bar is depends on the words, the window and the size of the letters. One that would take too much of the window goes away
  // with the rest of the page.
  useLayoutEffect(() => {
    const bar = place.current;
    if (bar === null) return;
    const measure = () => {
      const { height } = bar.getBoundingClientRect();
      const stays = height <= innerHeight * MOST_OF_WINDOW;
      bar.toggleAttribute("data-stays", stays);
      document.documentElement.style.setProperty("--strip", `${stays ? height : 0}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      removeEventListener("resize", measure);
      document.documentElement.style.removeProperty("--strip");
    };
  }, []);

  return (
    <>
      <div className="px-4 pt-4 pb-3 lg:px-6">
        <h1
          ref={heading}
          tabIndex={-1}
          className="line-clamp-2 text-xl font-semibold tracking-tight text-balance"
        >
          {title}
        </h1>
        <div className="mt-1 flex flex-wrap items-baseline gap-x-5">
          <p className="text-secondary">{modeAbout}</p>
          <a {...linkTo(`/work/files/${run.run_id}`)} className={WAY}>
            {words.strip.files}
          </a>
          <a {...linkTo(pathTo("/work/split", "run", run.run_id))} className={WAY}>
            {words.strip.beside}
          </a>
        </div>
      </div>
      <div
        ref={place}
        className="top-0 z-10 border-y border-subtle bg-canvas px-4 py-2 lg:px-6 data-stays:sticky"
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="min-w-0 flex-1 basis-40 font-medium">
            <Now view={view} doing={timeline.doing} waiting={waiting} />
          </p>
          {!isOver && (
            <Stop run={run} onStopped={onStopped} onOver={() => heading.current?.focus()} />
          )}
        </div>
        <dl className="mt-1 flex flex-wrap gap-x-5 gap-y-0.5 text-sm">
          <Part name={words.strip.project}>{oneLine(contract.project.display_name, 60)}</Part>
          <Part name={words.strip.branch}>
            {branch === null ? words.start.noBranch : oneLine(branch, 60)}
          </Part>
          <Part name={words.strip.mode}>{mode}</Part>
          <Part name={words.strip.conversation}>
            <Conversation sessionId={run.session_id} />
          </Part>
          {!isOver && (
            <Part name={words.strip.left}>{leftOf(run, timeline, now, words, format)}</Part>
          )}
        </dl>
      </div>
    </>
  );
}

export function Part({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-1.5">
      <dt className="shrink-0 text-muted">{name}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

/** What the run does at this moment, or how it has ended. */
export function Now({ view, doing, waiting }: { view: RunView; doing: Doing; waiting: number }) {
  const { run, is_lost } = view;
  const words = useWords();
  const format = useFormat();
  if (run.receipt === undefined && waiting > 0)
    return (
      <a href={`#${questionsOf(run.run_id)}`} className="underline-offset-4 hover:underline">
        <State sign="ask" tone="warn">
          {words.question.many(waiting)}
        </State>
      </a>
    );
  const isGone = nowOf({ state: run.state, is_lost }) === "gone";
  const { text, sign, tone } = isGone ? endOfState("gone", words) : endOf(run, words);
  const isAtWork = !isGone && (run.state === "running" || run.state === "verifying");
  const reason = reasonOf({ ...run, is_lost });
  return (
    <State sign={sign} tone={isAtWork ? "warn" : tone} isAtWork={isAtWork}>
      {isAtWork && doing.what !== "nothing" ? doingText(doing, words, format) : text}
      {reason !== null && !isAtWork && (
        <span className="font-normal text-secondary">
          {" – "}
          {words.reasons[reason] ?? reason.replaceAll("_", " ")}
        </span>
      )}
    </State>
  );
}

export function doingText(doing: Doing, words: Words, format: Format): string {
  if (doing.what !== "calls") return words.activity[doing.what];
  const call = `${words.activity.calls}: ${oneLine(doing.summary, 100)}`;
  if (doing.far === undefined) return call;
  const { done, of, text } = doing.far;
  const share = of === null ? 0 : Math.min(1, done / of);
  const far =
    of === null ? words.activity.soFar(done) : format.percent(Math.floor(100 * share) / 100);
  return [call, far, ...(text === "" ? [] : [oneLine(text, 160)])].join(" · ");
}

/** What is left of the limits. A model of this computer has no price, so no money can run out. */
export function leftOf(
  run: Run,
  { spent, model }: Pick<Timeline, "spent" | "model">,
  now: number,
  words: Words,
  format: Format,
): string {
  const { max_turns, max_tokens, max_wall_ms, max_cost_usd } = run.contract.caps;
  const { strip } = words;
  const about = spent.isCounted ? "" : `${strip.about} `;
  const parts = [
    ...(max_turns === undefined ? [] : [strip.turns(Math.max(0, max_turns - spent.turns))]),
    ...(max_tokens === undefined
      ? []
      : [`${about}${strip.tokens(format.short(Math.max(0, max_tokens - spent.tokens)))}`]),
    ...(max_cost_usd === undefined
      ? []
      : model.isLocal
        ? [words.agents.noPrice]
        : [`${about}${format.money(Math.max(0, max_cost_usd - spent.cost))}`]),
    ...(max_wall_ms === undefined
      ? []
      : [format.duration(Math.max(0, Date.parse(run.created_at) + max_wall_ms - now))]),
  ];
  return parts.join(" · ") || strip.noLimit;
}

interface StopProps {
  readonly run: Run;
  readonly onStopped: () => Promise<unknown>;
  /** The button goes away with the run, and the focus needs another place. */
  readonly onOver: () => void;
}

export function Stop({ run, onStopped, onOver }: StopProps) {
  const words = useWords();
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [isBusy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const command = useRef<{ epoch: number; id: string } | null>(null);
  /** The person has asked for it, so the focus is here when the bar changes. */
  const isAsked = useRef(false);
  const leave = useRef(onOver);
  leave.current = onOver;
  useEffect(
    () => () => {
      if (isAsked.current) leave.current();
    },
    [],
  );

  const stop = async () => {
    if (isBusy) return;
    setBusy(true);
    setNote(null);
    setError(null);
    const { run_id, lease_epoch } = run;
    if (command.current?.epoch !== lease_epoch)
      command.current = { epoch: lease_epoch, id: newCommand() };
    const body: CancelBody = { command_id: command.current.id, expected_revision: lease_epoch };
    try {
      await change("POST", `/runs/${encodeURIComponent(run_id)}/cancel`, body);
      isAsked.current = true;
      dialog.current?.close();
    } catch (why) {
      if (isUncertain(why)) setNote(words.stop.unknown);
      else if (why instanceof ApiFailed && why.code === "ERR_STALE_BASE") setNote(words.stop.stale);
      else if (why instanceof ApiFailed && why.code === "ERR_INVALID_TRANSITION")
        setNote(words.stop.over);
      else setError(why);
    }
    await onStopped();
    setBusy(false);
  };

  return (
    <>
      <Button look="danger" sign="stop" isSmall onClick={() => dialog.current?.showModal()}>
        {words.strip.stop}
      </Button>
      <dialog
        ref={dialog}
        aria-labelledby={id}
        onClose={() => {
          setNote(null);
          setError(null);
        }}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-strong bg-surface p-5 text-primary backdrop:bg-canvas/80 sm:p-6"
      >
        <div className="space-y-4">
          <h2 id={id} className="text-lg font-semibold">
            {words.stop.title}
          </h2>
          <p className="text-secondary">{words.stop.about}</p>
          <p role="status" className="text-warn empty:hidden">
            {note}
          </p>
          {error !== null && <Wrong error={error} />}
          <div className="flex flex-wrap gap-3">
            <Button look="usual" onClick={() => dialog.current?.close()}>
              {words.stop.no}
            </Button>
            <Button look="danger" sign="stop" isBusy={isBusy} onClick={() => void stop()}>
              {isBusy ? words.stop.stopping : words.stop.yes}
            </Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
