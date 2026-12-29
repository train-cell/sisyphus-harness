/** What has happened, in its order. The page follows it only while the person is at its end, and says when it does not. */
import type { Run } from "@harness/bff/wire";
import {
  createContext,
  memo,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { LinedText } from "../preview/lined-text.tsx";
import { usePreviewWords } from "../preview/words.ts";
import { useFormat } from "../ui/format.ts";
import { Icon, type Sign } from "../ui/icons.tsx";
import { useLayout } from "../ui/layout.ts";
import { Redacted } from "../ui/loaded.tsx";
import { Button, State, TONES, type Tone } from "../ui/parts.tsx";
import { Prose } from "../ui/safe-text.tsx";
import { oneLine } from "../ui/text.ts";
import { useWords } from "../words/index.ts";
import { AsksLine } from "./asks.tsx";
import { type Followed, useContent, wordsIn } from "./data.ts";
import { Output } from "./output.tsx";
import { yoursOf } from "./proof.ts";
import { InSession, ReplyButton } from "./replying.tsx";
import { sayingOf } from "./saying.ts";
import { Speak } from "./speak.tsx";
import { alongIn } from "./staying.ts";
import type { Call, Checked, Item, Remark } from "./timeline.ts";

/** So many entries come at once, when somebody asks for more of them. */
const PART = 300;
/** More than so many are never drawn, however long a run is. */
const DRAWN = 3 * PART;
/** Whoever is so near to the end wants to see what comes. */
const NEAR_PX = 120;

/** The part of the page that scrolls, for a run that stands in a pane beside others. Without one the whole page scrolls. */
export const Scroller = createContext<HTMLElement | null>(null);

const distance = ({ scrollHeight, clientHeight, scrollTop }: HTMLElement): number =>
  scrollHeight - clientHeight - scrollTop;

interface ActivityProps {
  readonly run: Run;
  readonly followed: Followed;
  /** Something above the list is more important now, so the page does not move away from it. */
  readonly isHeld: boolean;
  readonly isAsked: (approval: string) => boolean;
}

/** `away`: the person has scrolled up, and the page follows again when they come back. `stays`: they have said so. */
type Way = "follows" | "away" | "stays";

function useWay(length: number, isLive: boolean, isHeld: boolean, content: unknown) {
  // Whoever opens a run that has ended begins at its top: there is nothing to follow, and the bar says how it went.
  const [way, setWay] = useState<Way>(isLive ? "follows" : "away");
  /** Where the window over the list begins, and how long the list was, when the person left its end. */
  const [left, setLeft] = useState<{ start: number; seen: number } | null>(null);
  const start = left?.start ?? Math.max(0, length - PART);
  const leave = (next: Way) => {
    setWay(next);
    setLeft({ start, seen: length });
  };
  const pane = useContext(Scroller);
  const box = pane ?? document.documentElement;
  const now = useRef({ way, isLive, leave });
  now.current = { way, isLive, leave };

  // biome-ignore lint/correctness/useExhaustiveDependencies: the last entry can grow without a new one, so any new content counts
  useLayoutEffect(() => {
    if (way === "follows" && !isHeld && distance(box) > 0) box.scrollTo({ top: box.scrollHeight });
  }, [way, isHeld, content, box]);

  useEffect(() => {
    let last = box.scrollTop;
    const onScroll = () => {
      const isUp = box.scrollTop < last;
      last = box.scrollTop;
      const { way, isLive, leave } = now.current;
      if (way === "follows" && isUp && distance(box) > NEAR_PX) leave("away");
      if (way === "away" && isLive && !isUp && distance(box) < 2) {
        setWay("follows");
        setLeft(null);
      }
    };
    // The page itself tells it to the window, and a part of it only to itself.
    const teller = pane ?? window;
    teller.addEventListener("scroll", onScroll, { passive: true });
    return () => teller.removeEventListener("scroll", onScroll);
  }, [box, pane]);

  return {
    way,
    start,
    fresh: left === null ? 0 : length - left.seen,
    stay: () => leave("stays"),
    earlier: () => {
      setWay("stays");
      setLeft({ start: Math.max(0, start - PART), seen: left?.seen ?? length });
    },
    latest: () => {
      setLeft(null);
      setWay("follows");
    },
  };
}

export function Activity({
  run,
  followed: { timeline, line, readAgain },
  isHeld,
  isAsked,
}: ActivityProps) {
  const words = useWords();
  const { items } = timeline;
  const { way, start, fresh, stay, earlier, latest } = useWay(
    items.length,
    run.receipt === undefined,
    isHeld,
    items,
  );
  const shown = items.slice(start, start + DRAWN);
  const isAtEnd = start + shown.length === items.length;
  const yours = useMemo(() => yoursOf(run), [run]);

  return (
    <div>
      {start > 0 && (
        <Button isSmall className="mb-4" onClick={earlier}>
          {words.activity.earlier(start)}
        </Button>
      )}
      <InSession value={run.session_id}>
        <ol className="space-y-4">
          {start === 0 && (
            <Entry sign="person" name={words.activity.goal}>
              <Prose text={run.contract.goal} most={12} />
            </Entry>
          )}
          {shown.map((item) =>
            item.kind === "check" && yours.has(item.name) ? (
              <Entry key={item.id} sign="ask">
                <p className="text-secondary">{words.checks.yours}</p>
              </Entry>
            ) : (
              <ActivityLine
                key={item.id}
                item={item}
                runId={run.run_id}
                isHere={item.kind === "asked" && item.approval !== null && isAsked(item.approval)}
                sessionId={run.receipt === undefined ? run.session_id : null}
                onAgain={readAgain}
              />
            ),
          )}
        </ol>
      </InSession>
      {items.length === 0 && <p className="mt-4 text-secondary">{words.activity.empty}</p>}
      <div className="sticky bottom-0 mt-4 flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 border-t border-subtle bg-canvas py-2 text-sm">
        <p className="flex-1 basis-40 text-secondary">
          {line === "live" || line === "ended" || line === "opening" || line === "replaying"
            ? words.lines[line]
            : ""}
          {line === "live" &&
            ` · ${way === "follows" ? words.activity.following : words.activity.staying}`}
          {fresh > 0 && (
            <strong className="font-semibold text-primary"> · {words.activity.fresh(fresh)}</strong>
          )}
        </p>
        {way !== "follows" || !isAtEnd ? (
          <Button isSmall sign="down" onClick={latest}>
            {words.activity.latest}
          </Button>
        ) : (
          line === "live" && (
            <Button isSmall sign="pause" onClick={stay}>
              {words.activity.pause}
            </Button>
          )
        )}
      </div>
    </div>
  );
}

function Entry({
  sign,
  tone = "quiet",
  name,
  children,
}: {
  sign: Sign;
  tone?: Tone;
  name?: ReactNode;
  children: ReactNode;
}) {
  return (
    <li className="on-demand grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2.5">
      <Icon sign={sign} className={`mt-1 ${TONES[tone]}`} />
      <div className="min-w-0">
        {name !== undefined && <p className="text-sm text-muted">{name}</p>}
        {children}
      </div>
    </li>
  );
}

interface LineProps {
  readonly item: Item;
  readonly runId: string;
  readonly isHere: boolean;
  /** Where a message for the run goes. Null when it reads none any more. */
  readonly sessionId?: string | null;
  readonly onAgain: () => void;
}

/** An entry that stays the same is not drawn again, however many come after it. */
export const ActivityLine = memo(function ActivityLine({
  item,
  runId,
  isHere,
  sessionId = null,
  onAgain,
}: LineProps) {
  const words = useWords();
  switch (item.kind) {
    case "text":
      return (
        <Entry sign="text" name={words.activity.says}>
          {item.isOpen ? (
            <Prose text={item.text} most={Number.POSITIVE_INFINITY} />
          ) : item.answer === null || item.answer === "" ? (
            <Said id={`${runId}/${item.id}`} text={item.text} />
          ) : (
            <Kept runId={runId} handle={item.answer} saidAs={`${runId}/${item.id}`} />
          )}
        </Entry>
      );
    case "person":
      return (
        <Entry sign="person" name={words.activity.message}>
          {item.message !== null && <Kept runId={runId} handle={item.message} />}
        </Entry>
      );
    case "call":
      return <CallLine call={item} runId={runId} />;
    case "check":
      return <CheckLine check={item} runId={runId} />;
    case "asked":
      return (
        <Entry sign="ask" tone="warn" name={words.asked}>
          <p className="font-mono text-sm whitespace-pre-wrap">{words.askedAbout(item.summary)}</p>
          {item.approval === null ? (
            // Without a conversation the run is over, and nobody can answer it any more.
            <p className="mt-1 text-sm text-secondary">
              {sessionId === null ? words.askedOver : words.askedElsewhere}
            </p>
          ) : (
            isHere && <p className="mt-1 text-sm text-secondary">{words.askedHere}</p>
          )}
        </Entry>
      );
    case "asks":
      return (
        <Entry sign="ask" tone={item.isOpen ? "warn" : "quiet"} name={words.say.modelAsks}>
          <AsksLine item={item} sessionId={sessionId} />
        </Entry>
      );
    case "gap":
      return (
        <Entry sign="warn" tone="warn">
          <p>{words.gap[item.why]}</p>
          {item.why === "overflow" && (
            <Button isSmall sign="again" className="mt-2" onClick={onAgain}>
              {words.gap.again}
            </Button>
          )}
        </Entry>
      );
    case "remark":
      return <RemarkLine item={item} />;
  }
});

const REMARKS: Partial<Record<Remark, readonly [Sign, Tone]>> = {
  error: ["cross", "bad"],
  resumed: ["warn", "quiet"],
  attached: ["files", "quiet"],
  waits: ["clock", "warn"],
  queues: ["clock", "quiet"],
  holds_back: ["clock", "quiet"],
  puts_out: ["warn", "quiet"],
  loaded_unknown: ["warn", "quiet"],
};

function RemarkLine({ item }: { item: Extract<Item, { kind: "remark" }> }) {
  const words = useWords();
  const format = useFormat();
  const language = useLayout((layout) => layout.language);
  const detail = alongIn(language, item.remark, item.detail);
  const [sign, tone] = REMARKS[item.remark] ?? ["warn", "warn"];
  return (
    <Entry sign={sign} tone={tone}>
      <p>{words.remarks[item.remark]}</p>
      {detail !== "" && <p className="text-sm wrap-anywhere text-secondary">{detail}</p>}
      {item.until !== undefined && (
        <p className="text-sm text-secondary">
          <time dateTime={item.until}>{format.time(item.until)}</time>
        </p>
      )}
    </Entry>
  );
}

/** What the agent has said, for example its plan. A person can comment on any line of it, as on a line of a file, and hear it. */
function Said({ id, text }: { id: string; text: string }) {
  const words = usePreviewWords();
  const [isLined, setLined] = useState(false);
  if (text.trim() === "") return null;
  return (
    <>
      {isLined ? (
        <LinedText
          name={words.answer}
          text={text}
          path={`answer:${id}`}
          called={words.yours(oneLine(text, 60))}
        />
      ) : (
        <Prose text={text} most={200} />
      )}
      <div className="-ms-2.5 mt-1 flex flex-wrap items-center gap-x-2">
        <Button isSmall look="quiet" aria-expanded={isLined} onClick={() => setLined(!isLined)}>
          {isLined ? words.asText : words.byLine}
        </Button>
        <Speak text={text} />
        <ReplyButton text={text} />
      </div>
    </>
  );
}

/** Words that are not in the events any more, or never were. The record keeps them. `saidAs`: the agent has said them. */
function Kept({ runId, handle, saidAs }: { runId: string; handle: string; saidAs?: string }) {
  const words = useWords();
  const { data, error, refetch } = useContent(runId, handle, true);
  if (data !== undefined) {
    const text = wordsIn(data.text);
    return (
      <>
        {data.isRedacted && <Redacted />}
        {saidAs === undefined ? <Prose text={text} most={200} /> : <Said id={saidAs} text={text} />}
      </>
    );
  }
  if (error === null) return <p className="text-secondary">{words.loading}</p>;
  return (
    <Button isSmall sign="again" onClick={() => void refetch()}>
      {words.again}
    </Button>
  );
}

const CALLS: Readonly<Record<Call["state"], readonly [Sign, Tone]>> = {
  running: ["dot", "warn"],
  done: ["check", "good"],
  failed: ["cross", "bad"],
  unknown: ["ask", "warn"],
};

function CallLine({ call, runId }: { call: Call; runId: string }) {
  const words = useWords();
  const format = useFormat();
  const [sign, tone] = CALLS[call.state];
  const name = call.summary ?? call.tool;
  return (
    <Entry sign="command">
      <p className="font-mono text-sm whitespace-pre-wrap">
        {name.startsWith(call.tool) ? name : `${call.tool}: ${name}`}
      </p>
      <p className="text-sm">
        <State sign={sign} tone={tone} isAtWork={call.state === "running"}>
          {call.summary === null ? words.call.refused : words.call[call.state]}
          {call.code !== null && ` (${call.code})`}
          {call.ms !== null && call.state !== "failed" && (
            <span className="text-muted"> · {format.duration(call.ms)}</span>
          )}
          {call.isInside && <span className="text-muted"> · {words.call.inside}</span>}
        </State>
      </p>
      {call.answer !== null && (
        <Output
          runId={runId}
          handle={call.answer}
          of={name}
          isMessage
          isBrowser={call.tool === "browser"}
        />
      )}
    </Entry>
  );
}

function CheckLine({ check, runId }: { check: Checked; runId: string }) {
  const words = useWords();
  const format = useFormat();
  return (
    <Entry sign="files">
      <CheckState check={check} />
      {check.detail !== "" && (
        <p className="text-sm text-secondary">{sayingOf(check.detail, words, format)}</p>
      )}
      {check.evidence !== null && (
        <CheckOutput runId={runId} handle={check.evidence} name={check.name} />
      )}
    </Entry>
  );
}

const CHECKS: Readonly<Record<string, readonly [Sign, Tone]>> = {
  passed: ["check", "good"],
  failed: ["cross", "bad"],
  skipped: ["skip", "warn"],
  missing: ["warn", "warn"],
};

export function CheckState({ check }: { check: Pick<Checked, "name" | "outcome"> }) {
  const words = useWords();
  const [sign, tone] = CHECKS[check.outcome] ?? (["ask", "warn"] as const);
  const known: Readonly<Record<string, string>> = {
    passed: words.checks.passed,
    failed: words.checks.failed,
    skipped: words.checks.skipped,
    missing: words.checks.missing,
  };
  return (
    <p>
      <span className="font-medium">{check.name}</span>{" "}
      <State sign={sign} tone={tone}>
        {known[check.outcome] ?? check.outcome}
      </State>
    </p>
  );
}

export function CheckOutput({
  runId,
  handle,
  name,
}: {
  runId: string;
  handle: string;
  name: string;
}) {
  const words = useWords();
  return <Output runId={runId} handle={handle} of={name} label={words.checks.evidence} />;
}
