/**
 * The conversation of one session, as its runs tell it: what the person sent, what each run said, the tools it used and its
 * questions. The runs stand in the order they began. The newest ten are read at first; older ones wait for the person to ask.
 * The same reducer that the Studio uses gives the same turns. Long text opens on a full-screen sheet, so nothing is cut short.
 */
import { useEffect, useRef, useState } from "react";
import { type Item, NOTHING, reduce, type Timeline } from "../run/timeline.ts";
import { exposed } from "../ui/text.ts";
import { isWithdrawn } from "./api.ts";
import { useLive } from "./context.ts";
import { type Host, type Line, listRuns, Reading, type Run } from "./stream.ts";

/** Text longer than this is opened on the sheet, where all of it can be read. */
const LONG_TEXT = 400;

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
  const [listing, setListing] = useState<"opening" | "listed" | "refused">("opening");
  // What a screen reader is told: only the end of a live run and a question, never each piece of the answer.
  const [told, setTold] = useState<"" | "ended" | "asked">("");
  const [sheet, setSheet] = useState<string | null>(null);
  const reading = useRef<Reading | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);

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
        else setListing("refused");
      }
    })();
    return () => {
      current = false;
    };
  }, [sessionId, version, pages]);

  // The sheet gives the focus back to the button that opened it.
  useEffect(() => {
    if (sheet === null) opener.current?.focus();
  }, [sheet]);

  const values = Object.values(lines);
  const line =
    listing === "refused" || values.includes("refused")
      ? words.lineRefused
      : listing === "opening" || values.includes("opening")
        ? words.lineOpening
        : values.includes("reconnecting")
          ? words.linkReconnecting
          : words.lineLive;

  // The oldest run comes first, as the conversation reads.
  const shown = [...runs].reverse();

  return (
    <section aria-labelledby="conversation-title">
      <h3 id="conversation-title">{words.conversationTitle}</h3>
      <p className="help" role="status">
        {line}
      </p>
      <p className="sr-only" role="status">
        {told === "ended" ? words.toldEnded : told === "asked" ? words.toldAsked : ""}
      </p>
      {more ? (
        <button type="button" onClick={() => setPages((count) => count + 1)}>
          {words.earlierMessages}
        </button>
      ) : null}
      <div>
        {shown.map((run) => (
          <ol key={run.run_id} style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {(books[run.run_id]?.items ?? []).map((item) => (
              <Turn
                key={item.id}
                item={item}
                onOpen={(text, button) => {
                  opener.current = button;
                  setSheet(text);
                }}
              />
            ))}
          </ol>
        ))}
      </div>
      {sheet !== null ? <Sheet text={sheet} onClose={() => setSheet(null)} /> : null}
    </section>
  );
}

function Turn({
  item,
  onOpen,
}: {
  readonly item: Item;
  readonly onOpen: (text: string, button: HTMLButtonElement) => void;
}) {
  const { words } = useLive();
  switch (item.kind) {
    case "person":
      return (
        <li className="turn">
          <p className="label">{words.youSaid}</p>
          <p>{item.message === null ? words.unknownWords : exposed(item.message)}</p>
        </li>
      );
    case "text":
      return (
        <li className="turn">
          <p className="label">{words.theRun}</p>
          <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{exposed(item.text)}</p>
          {item.text.length > LONG_TEXT ? (
            <button type="button" onClick={(event) => onOpen(item.text, event.currentTarget)}>
              {words.openWhole}
            </button>
          ) : null}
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
      return <li className="turn help">{`${exposed(item.name)}: ${exposed(item.outcome)}`}</li>;
    case "asked":
      return <li className="turn help">{words.askedHere}</li>;
    case "remark":
      return <li className="turn help">{exposed(item.detail)}</li>;
    case "gap":
      return <li className="turn help">{words.gapHere}</li>;
    default:
      return null;
  }
}

function Sheet({ text, onClose }: { readonly text: string; readonly onClose: () => void }) {
  const { words } = useLive();
  const close = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);
  return (
    <section
      role="dialog"
      aria-modal="true"
      aria-labelledby="sheet-title"
      className="sheet"
      onKeyDown={(event) => {
        // The sheet is modal: Escape closes it, and Tab stays on its one control, so the focus never leaves the sheet.
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        } else if (event.key === "Tab") {
          event.preventDefault();
          close.current?.focus();
        }
      }}
    >
      <div className="row">
        <h3 id="sheet-title">{words.theRun}</h3>
        <button type="button" ref={close} onClick={onClose}>
          {words.closeSheet}
        </button>
      </div>
      <pre className="details">{exposed(text)}</pre>
    </section>
  );
}
