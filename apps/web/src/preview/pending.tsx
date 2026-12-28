/** The comments that wait, and where they go: into the run that works, into the next run of its session, or into a new task. */
import type { Begun } from "@harness/bff/wire";
import { useEffect, useRef, useState } from "react";
import { useChange } from "../api/change.ts";
import { LONG_MS } from "../api/client.ts";
import { go, runPath } from "../ui/address.ts";
import { Outcome } from "../ui/consequence.tsx";
import { TASK, useDraft } from "../ui/draft.ts";
import { Button, LinkButton, State } from "../ui/parts.tsx";
import { instructionOf, placeOf, useAllComments, useComments } from "./comments.ts";
import { Written } from "./lines.tsx";
import { usePreviewWords } from "./words.ts";

interface ForRunProps {
  readonly sessionId: string;
  /** It still reads what a person sends. */
  readonly isAtWork: boolean;
  /** Its program is gone: it reads them when somebody goes on with it. */
  readonly isGone: boolean;
}

/** The comments on the files and the answers of a run. */
export function PendingForRun({ sessionId, isAtWork, isGone }: ForRunProps) {
  const words = usePreviewWords();
  const comments = useComments(sessionId);
  const drop = useAllComments((all) => all.drop);
  const at = `/sessions/${encodeURIComponent(sessionId)}`;
  const steer = useChange<{ text: string }>({
    ...{ method: "POST", path: `${at}/steer`, touches: ["/runs"] },
  });
  const message = useChange<{ text: string }, Begun>({
    ...{ method: "POST", path: `${at}/messages`, touches: ["/runs"], within: LONG_MS },
  });
  const [way, setWay] = useState<"steer" | "message">("steer");
  const sent = way === "steer" ? steer : message;

  const send = async () => {
    const next = isAtWork ? steer : message;
    setWay(isAtWork ? "steer" : "message");
    const ids = new Set(comments.map(({ id }) => id));
    if (await next.send({ text: instructionOf(comments, words) })) drop(sessionId, ids);
  };

  /** The button goes away with the comments, so the focus goes to the words that say how it went. */
  const said = useRef<HTMLDivElement>(null);
  const isSent = sent.state.at === "done";
  useEffect(() => {
    if (isSent) said.current?.focus();
  }, [isSent]);

  if (comments.length === 0)
    return (
      <div ref={said} role="status" tabIndex={-1} className="empty:hidden">
        {steer.state.at === "done" && way === "steer" && (
          <State sign="check" tone="good">
            {isGone ? words.kept : words.steered}
          </State>
        )}
        {message.state.at === "done" && way === "message" && (
          <div className="flex flex-wrap items-center gap-3">
            <State sign="check" tone="good">
              {words.begun}
            </State>
            <LinkButton isSmall to={runPath(message.state.answer.run_id)}>
              {words.follow}
            </LinkButton>
          </div>
        )}
      </div>
    );
  return (
    <Pending topic={sessionId}>
      <p className="text-sm text-secondary">
        {isGone ? words.waits : isAtWork ? words.steers : words.begins}
      </p>
      <Outcome state={sent.state} />
      <Button look="main" isBusy={sent.state.at === "sending"} onClick={() => void send()}>
        {sent.state.at === "sending" ? words.sending : words.send(comments.length)}
      </Button>
    </Pending>
  );
}

/** The comments on the files of the project, which belong to no run yet. */
export function PendingForTask({ projectId }: { projectId: string }) {
  const words = usePreviewWords();
  const comments = useComments(projectId);
  const drop = useAllComments((all) => all.drop);
  const goal = useDraft(TASK);
  if (comments.length === 0) return null;
  return (
    <Pending topic={projectId}>
      <p className="text-sm text-secondary">{words.taskAbout}</p>
      <Button
        look="main"
        onClick={() => {
          // What the person has written there already stays.
          const before = goal.text.trimEnd();
          goal.write(`${before === "" ? "" : `${before}\n\n`}${instructionOf(comments, words)}`);
          drop(projectId, new Set(comments.map(({ id }) => id)));
          go("/");
        }}
      >
        {words.task}
      </Button>
    </Pending>
  );
}

function Pending({ topic, children }: { topic: string; children: React.ReactNode }) {
  const words = usePreviewWords();
  const comments = useComments(topic);
  const title = useRef<HTMLParagraphElement>(null);
  const onDrop = () =>
    (comments.length > 1 ? title.current : document.getElementById("content"))?.focus();
  return (
    <section
      aria-label={words.waiting(comments.length)}
      className="space-y-3 rounded-md border border-amber bg-surface p-4"
    >
      <p ref={title} tabIndex={-1} className="font-medium">
        {words.waiting(comments.length)}
      </p>
      <ul className="space-y-3">
        {comments.map((comment) => (
          <li key={comment.id}>
            <p className="font-mono text-sm text-secondary">{placeOf(comment, words)}</p>
            <Written topic={topic} comment={comment} onDrop={onDrop} />
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted">{words.notKept}</p>
      {children}
    </section>
  );
}
