/**
 * The conversation of one session, as its runs tell it: what the person sent, what each run said, the tools it used and its questions.
 * The runs stand in the order they began. A run that has ended is read once; the newest one is followed while it works. The same reducer
 * that the Studio uses gives the same turns. Long text opens on a full-screen sheet, so nothing is cut short.
 */
import type { StreamMessage } from "@harness/bff/wire";
import { useEffect, useRef, useState } from "react";
import { type Item, NOTHING, reduce, type Timeline } from "../run/timeline.ts";
import { exposed } from "../ui/text.ts";
import { isWithdrawn } from "./api.ts";
import { useLive } from "./context.ts";
import { followRun, hasEnded, type Line, listRuns } from "./stream.ts";

/** Text longer than this is opened on the sheet, where all of it can be read. */
const LONG_TEXT = 400;

/** Where the reading of a run stands: a line of its own, or over, or refused. */
type Reading = Line | "ended" | "refused";

export function Conversation({
  sessionId,
  version,
}: {
  readonly sessionId: string;
  /** Changes when the session may have a new run: the phone then lists the runs again. */
  readonly version: string;
}) {
  const { words, withdrawn } = useLive();
  const [runs, setRuns] = useState<readonly string[]>([]);
  const [books, setBooks] = useState<Readonly<Record<string, Timeline>>>({});
  const [readings, setReadings] = useState<Readonly<Record<string, Reading>>>({});
  const [listing, setListing] = useState<"opening" | "listed" | "refused">("opening");
  // What a screen reader is told: only the end of a run and a question, never each piece of the answer.
  const [told, setTold] = useState<"" | "ended" | "asked">("");
  const [sheet, setSheet] = useState<string | null>(null);
  const followers = useRef(new Map<string, () => void>());
  const finished = useRef(new Set<string>());
  const opener = useRef<HTMLButtonElement | null>(null);

  // Another session begins from nothing: the readings of the old one stop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the effect begins again for each session, and reads no value of it
  useEffect(() => {
    const open = followers.current;
    const done = finished.current;
    setRuns([]);
    setBooks({});
    setReadings({});
    setListing("opening");
    setTold("");
    return () => {
      for (const stop of open.values()) stop();
      open.clear();
      done.clear();
    };
  }, [sessionId]);

  // The runs are listed when the session may have changed. A run that is followed already, or has ended, is not asked for again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` tells the effect that the session may have a new run, and it is read again then
  useEffect(() => {
    let current = true;
    const open = followers.current;
    const done = finished.current;
    void (async () => {
      let listed: Awaited<ReturnType<typeof listRuns>>;
      try {
        listed = await listRuns(sessionId);
      } catch (failure) {
        if (!current) return;
        if (isWithdrawn(failure)) withdrawn("signedOut");
        else setListing("refused");
        return;
      }
      if (!current) return;
      setListing("listed");
      setRuns(listed.map((run) => run.run_id));
      for (const run of listed) {
        const id = run.run_id;
        if (open.has(id) || done.has(id)) continue;
        // A run that was open when the page was loaded is one that the phone follows live; the others are only read.
        const live = !hasEnded(run.state);
        const stop = followRun(id, {
          messages: (batch: readonly StreamMessage[]) => {
            setBooks((before) => ({ ...before, [id]: reduce(before[id] ?? NOTHING, batch) }));
            if (
              live &&
              batch.some(
                (one) => one.type === "event" && one.event.event_type === "approval_needed",
              )
            )
              setTold("asked");
          },
          ended: () => {
            open.delete(id);
            done.add(id);
            setReadings((before) => ({ ...before, [id]: "ended" }));
            if (live) setTold("ended");
          },
          line: (line) => setReadings((before) => ({ ...before, [id]: line })),
          refused: (status) => {
            open.delete(id);
            if (status === 401) withdrawn("signedOut");
            else setReadings((before) => ({ ...before, [id]: "refused" }));
          },
        });
        open.set(id, stop);
      }
    })();
    return () => {
      current = false;
    };
  }, [sessionId, version, withdrawn]);

  // The sheet gives the focus back to the button that opened it.
  useEffect(() => {
    if (sheet === null) opener.current?.focus();
  }, [sheet]);

  const values = Object.values(readings);
  const line =
    listing === "refused" || values.includes("refused")
      ? words.lineRefused
      : listing === "opening" || values.includes("opening")
        ? words.lineOpening
        : values.includes("reconnecting")
          ? words.linkReconnecting
          : words.lineLive;

  return (
    <section aria-labelledby="conversation-title">
      <h3 id="conversation-title">{words.conversationTitle}</h3>
      <p className="help" role="status">
        {line}
      </p>
      <p className="sr-only" role="status">
        {told === "ended" ? words.toldEnded : told === "asked" ? words.toldAsked : ""}
      </p>
      <section aria-label={words.conversationTitle}>
        {runs.map((id) => (
          <ol key={id} style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {(books[id]?.items ?? []).map((item) => (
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
      </section>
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
