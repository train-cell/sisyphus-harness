/** The comments that wait, and where they go: into the run that works, into the next run of its session, or into a new task. */
import type { Begun } from "@harness/bff/wire";
import { useState } from "react";
import { useChange } from "../api/change.ts";
import { LONG_MS } from "../api/client.ts";
import { go, runPath } from "../ui/address.ts";
import { Outcome } from "../ui/consequence.tsx";
import { Button, LinkButton, State } from "../ui/parts.tsx";
import { instructionOf, useAllComments, useComments } from "./comments.ts";
import { Written } from "./lines.tsx";
import { useTask } from "./task.ts";
import { usePreviewWords } from "./words.ts";

/** The comments on the files and the answers of a run. `isAtWork`: it still reads what a person sends. */
export function PendingForRun({ sessionId, isAtWork }: { sessionId: string; isAtWork: boolean }) {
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

  if (comments.length === 0)
    return (
      <div role="status" className="empty:hidden">
        {steer.state.at === "done" && way === "steer" && (
          <State sign="check" tone="good">
            {words.steered}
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
      <p className="text-sm text-secondary">{isAtWork ? words.steers : words.begins}</p>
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
  const write = useTask(({ write }) => write);
  if (comments.length === 0) return null;
  return (
    <Pending topic={projectId}>
      <p className="text-sm text-secondary">{words.taskAbout}</p>
      <Button
        look="main"
        onClick={() => {
          write(instructionOf(comments, words));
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
  return (
    <section
      aria-label={words.waiting(comments.length)}
      className="space-y-3 rounded-md border border-amber bg-surface p-4"
    >
      <p className="font-medium">{words.waiting(comments.length)}</p>
      <ul className="space-y-3">
        {comments.map((comment) => (
          <li key={comment.id}>
            <p className="font-mono text-sm text-secondary">
              {words.at(comment.called ?? comment.path, comment.line, comment.isBefore)}
            </p>
            <Written topic={topic} comment={comment} />
          </li>
        ))}
      </ul>
      <p className="text-sm text-muted">{words.notKept}</p>
      {children}
    </section>
  );
}
