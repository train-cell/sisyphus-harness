/**
 * The conversation of one session, as its run tells it: what the person sent, what the run said, the tools it used and its questions. The
 * same reducer that the Studio uses gives the same turns. Long text opens on a full-screen sheet, so nothing is cut short.
 */
import type { StreamMessage } from "@harness/bff/wire";
import { useEffect, useRef, useState } from "react";
import { type Item, NOTHING, reduce, type Timeline } from "../run/timeline.ts";
import { exposed } from "../ui/text.ts";
import { useLive } from "./context.ts";
import { followSession, type Line } from "./stream.ts";

/** Text longer than this is opened on the sheet, where all of it can be read. */
const LONG_TEXT = 400;

export function Conversation({ sessionId }: { readonly sessionId: string }) {
  const { words, withdrawn } = useLive();
  const [timeline, setTimeline] = useState<Timeline>(NOTHING);
  const [line, setLine] = useState<Line | "refused">("opening");
  const [sheet, setSheet] = useState<string | null>(null);

  useEffect(() => {
    setTimeline(NOTHING);
    setLine("opening");
    return followSession(sessionId, {
      messages: (batch: readonly StreamMessage[]) => setTimeline((before) => reduce(before, batch)),
      line: setLine,
      refused: (status) => {
        if (status === 401) withdrawn("signedOut");
        else setLine("refused");
      },
    });
  }, [sessionId, withdrawn]);

  const lineWords: Record<Line | "refused", string> = {
    opening: words.lineOpening,
    live: words.lineLive,
    reconnecting: words.linkReconnecting,
    refused: words.lineRefused,
  };

  return (
    <section aria-labelledby="conversation-title">
      <h3 id="conversation-title">{words.conversationTitle}</h3>
      <p className="help" role="status">
        {lineWords[line]}
      </p>
      <div role="log" aria-label={words.conversationTitle}>
        <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {timeline.items.map((item) => (
            <Turn key={item.id} item={item} onOpen={setSheet} />
          ))}
        </ol>
      </div>
      {sheet !== null ? <Sheet text={sheet} onClose={() => setSheet(null)} /> : null}
    </section>
  );
}

function Turn({ item, onOpen }: { readonly item: Item; readonly onOpen: (text: string) => void }) {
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
            <button type="button" onClick={() => onOpen(item.text)}>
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
    <section role="dialog" aria-modal="true" aria-labelledby="sheet-title" className="sheet">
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
