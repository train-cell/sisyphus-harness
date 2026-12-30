/**
 * The conversation of one session, as its runs tell it: what the person sent, what each run said, the tools it used and its
 * questions. The runs stand in the order they began. The newest ten are read at first; older ones wait for the person to ask.
 * The same reducer that the Studio uses gives the same turns. Long text opens on a full-screen sheet, so nothing is cut short. The page
 * follows the newest words only while the person is at the end; whoever reads further up stays there, and has a button to the end.
 */
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { alongIn } from "../run/staying.ts";
import { type Item, NOTHING, reduce, type Timeline } from "../run/timeline.ts";
import { exposed } from "../ui/text.ts";
import { isWithdrawn, PhoneFailed } from "./api.ts";
import { AskTurn } from "./asks.tsx";
import { timeIn, useLive } from "./context.ts";
import { State } from "./icons.tsx";
import { Proof } from "./proof.tsx";
import { Sheet } from "./sheet.tsx";
import { Speak } from "./speak.tsx";
import { type Host, hasEnded, type Line, listRuns, Reading, type Run } from "./stream.ts";

/** Text longer than this is opened on the sheet, where all of it can be read. */
const LONG_TEXT = 400;
/** The check that a run has when no program can decide it. No program runs it, so it has not "not run". */
const YOURS = "person";
/** So near to the end of the page counts as being there. */
const NEAR_END_PX = 120;

const isAtEnd = (): boolean =>
  window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - NEAR_END_PX;
const toEnd = (): void => window.scrollTo(0, document.documentElement.scrollHeight);

/**
 * Goes with the end of the page while the person is there, whatever makes `box` longer: words, or the proof that comes after them. Only
 * whoever scrolls up leaves the end. False from then on, until they are back at it.
 */
function useFollowing(box: RefObject<HTMLElement | null>): boolean {
  const [isThere, setThere] = useState(true);
  useLayoutEffect(() => {
    let follows = true;
    let last = window.scrollY;
    const look = (): void => {
      const now = window.scrollY;
      // The page can have grown since it was moved. That is no scrolling up.
      if (isAtEnd()) follows = true;
      else if (now < last) follows = false;
      last = now;
      setThere(follows);
    };
    const grown = new ResizeObserver(() => {
      if (follows) toEnd();
    });
    if (box.current !== null) grown.observe(box.current);
    window.addEventListener("scroll", look, { passive: true });
    return () => {
      grown.disconnect();
      window.removeEventListener("scroll", look);
    };
  }, [box]);
  return isThere;
}

export function Conversation({
  sessionId,
  version,
}: {
  readonly sessionId: string;
  /** Changes when the session may have a new run: the phone then lists the runs again. */
  readonly version: string;
}) {
  const { words, withdrawn } = useLive();
  const withdrawnNow = useRef(withdrawn);
  withdrawnNow.current = withdrawn;
  const [pages, setPages] = useState(1);
  const [more, setMore] = useState(false);
  const [runs, setRuns] = useState<readonly Run[]>([]);
  const [books, setBooks] = useState<Readonly<Record<string, Timeline>>>({});
  const [lines, setLines] = useState<Readonly<Record<string, Line | "refused">>>({});
  const [listing, setListing] = useState<"opening" | "listed" | "refused" | "broken">("opening");
  // What a screen reader is told: only the end of a live run and a question, never each piece of the answer.
  const [told, setTold] = useState<"" | "ended" | "asked" | "asks">("");
  const [sheet, setSheet] = useState<string | null>(null);
  const reading = useRef<Reading | null>(null);

  // Another session begins from nothing: the readings of the old one stop, and the new one is read from its first run.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the effect begins again for each session, and reads no value of it
  useEffect(() => {
    setRuns([]);
    setBooks({});
    setLines({});
    setListing("opening");
    setTold("");
    setPages(1);
    setMore(false);
    const host: Host = {
      messages: (runId, live, batch) => {
        setBooks((before) => ({ ...before, [runId]: reduce(before[runId] ?? NOTHING, batch) }));
        if (
          live &&
          batch.some((one) => one.type === "event" && one.event.event_type === "approval_needed")
        )
          setTold("asked");
        if (live && batch.some((one) => one.type === "event" && one.event.payload.phase === "asks"))
          setTold("asks");
      },
      line: (runId, line) => setLines((before) => ({ ...before, [runId]: line })),
      ended: (runId, live) => {
        setLines((before) => {
          const next = { ...before };
          delete next[runId];
          return next;
        });
        if (live) setTold("ended");
      },
      refused: (runId, status) => {
        if (status === 401) withdrawnNow.current("signedOut");
        else setLines((before) => ({ ...before, [runId]: "refused" }));
      },
    };
    const reader = new Reading(host);
    reading.current = reader;
    return () => {
      reader.stop();
      reading.current = null;
    };
  }, [sessionId]);

  // The runs are listed when the session may have changed, and when older runs are asked for. The reader reads what has changed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` tells the effect that the session may have a new run, and it is read again then
  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const listed = await listRuns(sessionId, pages);
        if (!current) return;
        setListing("listed");
        setMore(listed.more);
        setRuns(listed.runs);
        reading.current?.show(listed.runs);
      } catch (failure) {
        if (!current) return;
        if (isWithdrawn(failure)) withdrawnNow.current("signedOut");
        // Only an answer of the server is a refusal. A line that breaks comes back, and the list is read again then.
        else setListing(failure instanceof PhoneFailed ? "refused" : "broken");
      }
    })();
    return () => {
      current = false;
    };
  }, [sessionId, version, pages]);

  const values = Object.values(lines);
  const isBroken = listing === "broken" || values.includes("reconnecting");
  const line =
    listing === "refused" || values.includes("refused")
      ? words.lineRefused
      : isBroken
        ? words.linkReconnecting
        : listing === "opening" || values.includes("opening")
          ? words.lineOpening
          : words.lineLive;

  // The oldest run comes first, as the conversation reads.
  const shown = [...runs].reverse();
  const last = runs[0];
  const box = useRef<HTMLElement | null>(null);
  const isFollowing = useFollowing(box);

  return (
    <section aria-labelledby="conversation-title" className="stack" ref={box}>
      <h3 id="conversation-title">{words.conversationTitle}</h3>
      <State
        role="status"
        sign={
          listing === "refused" || values.includes("refused")
            ? "fail"
            : isBroken
              ? "warn"
              : listing === "opening" || values.includes("opening")
                ? "wait"
                : "ok"
        }
      >
        {line}
      </State>
      <p className="sr-only" role="status">
        {told === "ended"
          ? words.toldEnded
          : told === "asked"
            ? words.toldAsked
            : told === "asks"
              ? words.toldAsks
              : ""}
      </p>
      {more ? (
        <button type="button" onClick={() => setPages((count) => count + 1)}>
          {words.earlierMessages}
        </button>
      ) : null}
      <div>
        {shown.map((run) => (
          <ol key={run.run_id} className="plain">
            {/* What the person asked is the beginning of the run, and not an event of it. */}
            <li className="turn mine">
              <p className="label">{words.youSaid}</p>
              <p className="said">{exposed(run.goal)}</p>
            </li>
            {(books[run.run_id]?.items ?? []).map((item) => (
              <Turn key={item.id} item={item} sessionId={sessionId} onOpen={setSheet} />
            ))}
          </ol>
        ))}
      </div>
      {last !== undefined && hasEnded(last.state) ? (
        <Proof key={last.run_id} runId={last.run_id} />
      ) : null}
      {isFollowing ? null : (
        <button type="button" className="to-newest" onClick={toEnd}>
          {words.toNewest}
        </button>
      )}
      {sheet !== null ? (
        <Sheet title={words.theRun} onClose={() => setSheet(null)}>
          <pre className="details">{exposed(sheet)}</pre>
        </Sheet>
      ) : null}
    </section>
  );
}

function Turn({
  item,
  sessionId,
  onOpen,
}: {
  readonly item: Item;
  readonly sessionId: string;
  readonly onOpen: (text: string) => void;
}) {
  const { words, acts, language } = useLive();
  switch (item.kind) {
    case "person":
      return (
        <li className="turn">
          <p className="label">{words.youSaid}</p>
          <p className="said">
            {item.message === null ? words.unknownWords : exposed(item.message)}
          </p>
        </li>
      );
    case "text":
      return (
        <li className="turn">
          <p className="label">{words.theRun}</p>
          <p className="said">{item.text === "" ? words.answerGone : exposed(item.text)}</p>
          {item.text.length > LONG_TEXT ? (
            <button type="button" onClick={() => onOpen(item.text)}>
              {words.openWhole}
            </button>
          ) : null}
          {/* The voice is work of the computer, so only a phone that may act asks for it. */}
          {acts === true && !item.isOpen ? <Speak text={item.text} /> : null}
        </li>
      );
    case "call":
      return (
        <li className="turn help">
          {words.toolLabel(exposed(item.tool), words.callStates[item.state])}
          {item.summary === null ? null : ` · ${exposed(item.summary)}`}
        </li>
      );
    case "check":
      return (
        <li className="turn help">
          {item.name === YOURS && item.outcome === "missing"
            ? words.checkYours
            : words.checkSaid(
                exposed(item.name),
                words.outcomes[item.outcome] ?? exposed(item.outcome),
              )}
        </li>
      );
    case "asked":
      return <li className="turn help">{words.asked}</li>;
    case "asks":
      return <AskTurn item={item} sessionId={sessionId} />;
    case "remark":
      return (
        <li className="turn help">
          {words.remarks[item.remark]}
          {item.detail === "" ? null : ` ${exposed(alongIn(language, item.remark, item.detail))}`}
          {item.until === undefined ? null : ` ${timeIn(language, item.until)}`}
        </li>
      );
    case "gap":
      return <li className="turn help">{words.gapHere}</li>;
    default:
      return null;
  }
}
