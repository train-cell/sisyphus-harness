/** The conversations of the computer, and which one is open. It is one line until the person wants another one. */
import type { SessionList } from "@harness/bff/wire";
import { useId, useState } from "react";
import { exposedName } from "../ui/text.ts";
import { timeIn, useLive } from "./context.ts";
import { Icon } from "./icons.tsx";

type Session = SessionList["sessions"][number];

const nameOf = ({ project_id, git_branch }: Session): string =>
  exposedName(`${project_id}${git_branch ? ` · ${git_branch}` : ""}`);

export function Sessions({
  sessions,
  session,
  onChoose,
}: {
  readonly sessions: readonly Session[];
  readonly session: Session;
  readonly onChoose: (id: string) => void;
}) {
  const { words, language } = useLive();
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  const line = (one: Session) => (
    <>
      <span>{nameOf(one)}</span>
      <time className="help" dateTime={one.created_at}>
        {timeIn(language, one.created_at)}
      </time>
    </>
  );
  return (
    <div className="card">
      <button
        type="button"
        className="line"
        aria-expanded={isOpen}
        aria-controls={id}
        onClick={() => setOpen(!isOpen)}
      >
        <Icon sign="open" />
        <span className="help">{words.sessionNow}</span>
        {line(session)}
      </button>
      <ul id={id} className="plain" hidden={!isOpen}>
        {sessions.map((one) => (
          <li key={one.session_id}>
            <button
              type="button"
              className="line"
              aria-pressed={one.session_id === session.session_id}
              onClick={() => {
                onChoose(one.session_id);
                setOpen(false);
              }}
            >
              {line(one)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
