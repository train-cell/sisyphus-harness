/** The conversations of the computer, the one that is open as its runs tell it, and a message for it. */
import type { PhoneSessions } from "@harness/bff/wire";
import { useEffect, useState } from "react";
import { Composer } from "./composer.tsx";
import { useLive } from "./context.ts";
import { Conversation } from "./conversation.tsx";
import type { Draft } from "./draft.ts";
import { State } from "./icons.tsx";
import { type Polled, whyNotRead } from "./poll.ts";
import { Sessions } from "./sessions.tsx";

export interface Talk {
  readonly listed: Polled<PhoneSessions>;
  readonly chosen: string | null;
  readonly choose: (id: string) => void;
  readonly draft: Draft;
}

/** The conversation that is open: the one that the person chose, or the newest one. */
export const openOf = ({ listed, chosen }: Pick<Talk, "listed" | "chosen">) => {
  const sessions = listed.data?.sessions ?? [];
  return sessions.find((one) => one.session_id === chosen) ?? sessions[0];
};

export function Chat({ talk }: { readonly talk: Talk }) {
  const { words } = useLive();
  const { listed, draft } = talk;
  // Each look at the sessions counts, so the runs of the open session are listed again about as often: a run that someone else began
  // shows up without a new load. The session list does not change when a run begins.
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (listed.data !== undefined) setLooks((count) => count + 1);
  }, [listed.data]);
  const session = openOf(talk);

  return (
    <section aria-labelledby="chat-title" className="stack">
      <h2 id="chat-title">{words.chatTitle}</h2>
      <Listed talk={talk} />
      {session !== undefined ? (
        <>
          <Conversation
            key={session.session_id}
            sessionId={session.session_id}
            version={`${looks} ${draft.sent}`}
          />
          <Composer draft={draft} sessionId={session.session_id} label={words.chatMessage} />
        </>
      ) : null}
    </section>
  );
}

/** Which conversations there are, or that they are loading, that there is none, or that they could not be read. */
export function Listed({ talk }: { readonly talk: Talk }) {
  const { words } = useLive();
  const { data, failure } = talk.listed;
  const session = openOf(talk);
  return (
    <>
      {failure !== undefined ? (
        <State sign="warn" role="alert">
          {whyNotRead(failure, words)}
        </State>
      ) : null}
      {data === undefined && failure === undefined ? (
        <State sign="wait" role="status">
          {words.statusLoading}
        </State>
      ) : null}
      {data !== undefined && session === undefined ? (
        <p className="note">{words.chatEmpty}</p>
      ) : null}
      {data !== undefined && session !== undefined ? (
        <Sessions sessions={data.sessions} session={session} onChoose={talk.choose} />
      ) : null}
    </>
  );
}
