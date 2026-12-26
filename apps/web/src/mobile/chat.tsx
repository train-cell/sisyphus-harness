/**
 * The sessions of the computer, and a message for the one that is open. A message is sent once for each press: while it is on its way no
 * button works, and when nobody knows whether it arrived the text stays, so nothing is sent again by a repeat without a new press.
 */
import type { SessionList } from "@harness/bff/wire";
import { useEffect, useRef, useState } from "react";
import { exposed } from "../ui/text.ts";
import { call, isWithdrawn, newCommand, PhoneFailed } from "./api.ts";
import { useLive } from "./context.ts";
import { Conversation } from "./conversation.tsx";
import { usePolled } from "./poll.ts";

const LOOK_EVERY_MS = 10_000;

export function Chat() {
  const { words, language, withdrawn } = useLive();
  const listed = usePolled<SessionList>("/sessions?limit=20", LOOK_EVERY_MS);
  // Each look at the sessions counts, so the runs of the open session are listed again about as often: a run that someone else began
  // shows up without a new load. The session list does not change when a run begins.
  const [looks, setLooks] = useState(0);
  useEffect(() => {
    if (listed.data !== undefined) setLooks((count) => count + 1);
  }, [listed.data]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  // Counts a press at once, so a second press before the screen is drawn again sends nothing more.
  const inFlight = useRef(false);
  // The ID of the text that is on its way, or whose answer nobody has. The same text keeps the same ID until an answer has come, so a
  // press after "nobody knows" cannot begin a second run.
  const pending = useRef<{ readonly text: string; readonly command: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Counts the messages that this phone sent, so the conversation is read again at once.
  const [sent, setSent] = useState(0);

  const sessions = listed.data?.sessions ?? [];
  const session = sessions.find((one) => one.session_id === chosen) ?? sessions[0];

  async function send() {
    if (inFlight.current || session === undefined) return;
    const body = text.trim();
    if (body === "") return;
    const command = pending.current?.text === body ? pending.current.command : newCommand();
    pending.current = { text: body, command };
    inFlight.current = true;
    setSending(true);
    setNotice(null);
    try {
      await call("POST", `/sessions/${encodeURIComponent(session.session_id)}/messages`, {
        command_id: command,
        text: body,
      });
      pending.current = null;
      setText("");
      setSent((count) => count + 1);
      setNotice(words.chatSent);
    } catch (failure) {
      if (isWithdrawn(failure)) {
        pending.current = null;
        withdrawn("signedOut");
      } else if (failure instanceof PhoneFailed && failure.retry !== "after_reconcile") {
        // The server answered and said no: nothing was done, so the next press may use a new ID.
        pending.current = null;
        setNotice(words.chatRefused);
      } else setNotice(words.chatUnknown);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="chat-title" className="body" style={{ padding: 0 }}>
      <h2 id="chat-title">{words.chatTitle}</h2>
      {notice !== null ? (
        <p className="note" role="status">
          {notice}
        </p>
      ) : null}
      {listed.data !== undefined && sessions.length === 0 ? (
        <p className="note">{words.chatEmpty}</p>
      ) : null}
      <ul className="body" style={{ padding: 0, listStyle: "none" }}>
        {sessions.map((one) => (
          <li key={one.session_id}>
            <button
              type="button"
              aria-pressed={session?.session_id === one.session_id}
              onClick={() => setChosen(one.session_id)}
              style={{ width: "100%", textAlign: "start" }}
            >
              <time dateTime={one.created_at}>
                {new Date(one.created_at).toLocaleString(language === "el" ? "el-GR" : "en-GB")}
              </time>{" "}
              <span className="help">
                {exposed(`${one.project_id}${one.git_branch ? ` · ${one.git_branch}` : ""}`)}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {session !== undefined ? (
        <Conversation sessionId={session.session_id} version={`${looks} ${sent}`} />
      ) : null}
      {session !== undefined ? (
        <form
          className="card"
          onSubmit={(event) => {
            event.preventDefault();
            void send();
          }}
        >
          <div className="field">
            <label htmlFor="chat-text">{words.chatMessage}</label>
            <textarea
              id="chat-text"
              value={text}
              placeholder={words.chatPlaceholder}
              onChange={(event) => setText(event.target.value)}
              maxLength={8000}
            />
          </div>
          <div>
            <button type="submit" className="primary" disabled={sending || text.trim() === ""}>
              {sending ? words.sending : words.chatSend}
            </button>
          </div>
        </form>
      ) : null}
    </section>
  );
}
