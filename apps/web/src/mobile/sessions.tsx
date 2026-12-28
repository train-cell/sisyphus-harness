/** The conversations of the computer, and which one is open. It is one line until the person wants another one. */
import type { PhoneSession } from "@harness/bff/wire";
import { useId, useState } from "react";
import { exposedName } from "../ui/text.ts";
import { timeIn, useLive } from "./context.ts";
import { Icon } from "./icons.tsx";
import { projectIn } from "./overview.tsx";

export function Sessions({
  sessions,
  session,
  onChoose,
}: {
  readonly sessions: readonly PhoneSession[];
  readonly session: PhoneSession;
  readonly onChoose: (id: string) => void;
}) {
  const { words, language } = useLive();
  const [isOpen, setOpen] = useState(false);
  const id = useId();
  // The name that the person gave the conversation comes first; the project and the branch stay after it, so the place is known.
  const where = (one: PhoneSession): string =>
    `${projectIn(one, words)}${one.git_branch ? ` · ${exposedName(one.git_branch)}` : ""}`;
  const nameOf = (one: PhoneSession): string =>
    one.name === null ? where(one) : `${exposedName(one.name)} · ${where(one)}`;
  const line = (one: PhoneSession) => (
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
